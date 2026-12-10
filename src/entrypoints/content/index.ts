import "./style.css";
import { browser } from "wxt/browser";
import { detectPageLanguage, pageLanguages, shouldAutoTranslate } from "@/lib/auto-translate";
import { stateReporter } from "@/lib/badge";
import type { BackgroundRequest, ContentCommand, ContentState } from "@/lib/messages";
import { PageTranslator } from "@/lib/page";
import { pickElement } from "@/lib/picker";
import { DEFAULT_SETTINGS, getSettings, watchSettings, type Settings } from "@/lib/settings";
import { OriginalTooltip } from "@/lib/tooltip";

export default defineContentScript({
  matches: ["<all_urls>"],
  runAt: "document_idle",

  async main() {
    // Injected on demand into a tab that already had it (see sendToTab), it would answer twice.
    const w = window as typeof window & { __inSituTranslator?: true };
    if (w.__inSituTranslator) return;
    w.__inSituTranslator = true;
    const page = new PageTranslator(document, DEFAULT_SETTINGS);
    // Listeners go in before the first await, so a command sent while the settings load
    // still finds a receiver; it waits for them in handle().
    // A change that lands while the first read is in flight is newer than what that read returns.
    let changed: Settings | undefined;
    let latest = DEFAULT_SETTINGS;
    let pageLang: string | undefined;
    const applyLanguages = () => page.setLanguages(pageLanguages(latest, pageLang));
    const settings = getSettings().then((s) => {
      if (!changed) {
        latest = s;
        applyLanguages();
      }
      return changed ?? s;
    });
    let tooltip: OriginalTooltip | undefined;
    watchSettings((s) => {
      changed = latest = s;
      if (applyLanguages()) tooltip?.hide();
    });
    const ensureTooltip = () => (tooltip ??= new OriginalTooltip(document, page.ownership));

    // Reading the text lays the page out, so only a page about to be translated, or the popup, pays
    // for it. It must read the original, so it runs before anything is translated.
    let detecting: Promise<string | undefined> | undefined;
    const detectLanguage = () =>
      (detecting ??= detectPageLanguage(document, (text) => browser.i18n.detectLanguage(text)).then((lang) => {
        pageLang = lang;
        applyLanguages();
        return lang;
      }));
    const state = (): ContentState => ({
      pageLang,
      active: page.hasTranslations,
      pending: page.pending,
      engines: page.engines,
      lastError: page.lastError,
    });
    const report = stateReporter(state, (s) => {
      browser.runtime.sendMessage({ type: "page-state", state: s } satisfies BackgroundRequest).catch(() => {});
    });
    page.onChange = () => report();

    const autoTranslated = (async () => {
      const s = await settings;
      const hasRule = s.alwaysTranslate.includes(location.hostname) || s.alwaysTranslateLanguages.length > 0;
      if (!hasRule || s.neverTranslate.includes(location.hostname)) return;
      const lang = await detectLanguage();
      // The rules may have changed while the language was being detected.
      if (shouldAutoTranslate(location.hostname, lang, latest)) {
        ensureTooltip();
        page.translatePage();
      }
    })().catch(console.error);

    // A command waits for the load-time decision, which would otherwise undo a restore sent meanwhile.
    const handle = async (cmd: ContentCommand): Promise<ContentState> => {
      await autoTranslated;
      if (cmd.type !== "restore" && cmd.type !== "pick-element") await detectLanguage();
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
            await detectLanguage();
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
      // Unanswered, the sender would take this tab for one without the script and inject another.
      handle(msg).then(sendResponse, (e: unknown) => {
        console.error(e);
        sendResponse(state());
      });
      return true;
    });

    addEventListener("pagehide", (e) => {
      if (e.persisted) page.suspend();
    });
    addEventListener("pageshow", (e) => {
      page.resume();
      // The browser cleared the tab's badge when the reader navigated away from this page.
      if (e.persisted) report(true);
    });
  },
});
