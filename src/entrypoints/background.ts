import { browser } from "wxt/browser";
import { badgeFor } from "@/lib/badge";
import { cacheClear } from "@/lib/cache";
import { t } from "@/lib/i18n";
import { inProcessHost, LocalEngine, offscreenHost, type LocalHost } from "@/lib/engines/local";
import { ServerEngine } from "@/lib/engines/server";
import {
  respond,
  TRANSLATE_PORT,
  type BackgroundRequest,
  type ContentCommand,
  type ContentState,
  type PortRequest,
  type PortResponse,
} from "@/lib/messages";
import { MAX_LOCAL_PARALLELISM } from "@/lib/local/runtime";

const BENCHMARK_COUNTS = [1, 2, 4, MAX_LOCAL_PARALLELISM];
import { changeSettings, getSettings, watchSettings, withLanguageRule, withSiteRule, type Settings } from "@/lib/settings";
import { sendToTab } from "@/lib/tabs";
import { Translator } from "@/lib/translator";

export default defineBackground({
  // Firefox keeps the page alive so the WebGPU model stays loaded between requests.
  persistent: true,

  main() {
    const localHost: LocalHost = import.meta.env.FIREFOX ? inProcessHost : offscreenHost();
    const localEngine = new LocalEngine(localHost);
    let settings: Settings | undefined;
    let translator: Translator | undefined;
    let appliedLocalConcurrency = 1;
    // Configuration applies one at a time, in arrival order: a slower host
    // acknowledgement must not let an older callback overwrite a newer one.
    let configuring: Promise<void> = Promise.resolve();

    const applyConfigure = async (s: Settings, initial: boolean) => {
      // A change that landed while the first read was in flight is newer than what that read returns.
      if (initial && settings !== undefined) return;
      settings = s;
      // Normalize once: the runtime clamps n_parallel, but the limiter must be
      // clamped here too, or a stored value above the maximum outruns the slots.
      const next = Math.min(MAX_LOCAL_PARALLELISM, Math.max(1, Math.round(s.localConcurrency) || 1));
      const apply = (localConcurrency: number) => {
        const config = {
          mode: s.engine,
          server: new ServerEngine(s.serverUrl, s.model, s.profile),
          local: localEngine,
          concurrency: s.concurrency,
          localConcurrency,
        };
        if (translator) translator.reconfigure(config);
        else translator = new Translator(config);
      };
      // The engine loads with a fixed number of slots. Lower the limiter to the
      // smaller of the old and new counts before touching the host, so queued
      // requests released while the host switches never outrun the slots the
      // engine being loaded will have; raise it only after the host acknowledges.
      apply(Math.min(appliedLocalConcurrency, next));
      try {
        await localEngine.configure(next);
        appliedLocalConcurrency = next;
      } catch (e) {
        console.warn("could not apply local parallelism", e);
        // The host may have applied the change even though its acknowledgement
        // was lost, so its slot count is unknown. Stay at the safe limit of
        // one until a configuration is acknowledged.
        appliedLocalConcurrency = 1;
      }
      apply(appliedLocalConcurrency);
    };
    const configure = (s: Settings, initial = false): Promise<void> => {
      const run = configuring.then(() => applyConfigure(s, initial));
      configuring = run.catch(() => {});
      return run;
    };
    const ready = getSettings().then((s) => configure(s, true));
    watchSettings((s) => void configure(s));

    browser.runtime.onConnect.addListener((port) => {
      if (port.name !== TRANSLATE_PORT) return;
      const controller = new AbortController();
      port.onDisconnect.addListener(() => controller.abort(new DOMException("page closed", "AbortError")));

      const cancels = new Map<number, AbortController>();

      port.onMessage.addListener(async (msg: PortRequest) => {
        if (msg.type === "cancel") {
          cancels.get(msg.id)?.abort(new DOMException("scrolled away", "AbortError"));
          return;
        }
        const cancel = new AbortController();
        cancels.set(msg.id, cancel);
        const reply = (res: PortResponse) => {
          if (!controller.signal.aborted) port.postMessage(res);
        };
        try {
          await ready;
          // A settings change may have been applied after the initial read but
          // still be in flight; wait for it so translator is the current one.
          await configuring;
          const { translation, engine } = await translator!.translate(
            { text: msg.text, sourceLang: msg.sourceLang, targetLang: msg.targetLang, context: msg.context || undefined },
            controller.signal,
            AbortSignal.any([controller.signal, cancel.signal]),
            msg.shape,
          );
          reply({ type: "result", id: msg.id, translation, engine });
        } catch (e) {
          if (cancel.signal.aborted) reply({ type: "cancelled", id: msg.id });
          else reply({ type: "error", id: msg.id, message: e instanceof Error ? e.message : String(e) });
        } finally {
          cancels.delete(msg.id);
        }
      });
    });

    // Firefox for Android has a browserAction without setBadgeText or setBadgeBackgroundColor.
    const action = browser.action ?? browser.browserAction;
    const showBadge = (tabId: number, state: ContentState) => {
      const badge = badgeFor(state);
      const [key, ...subs] = badge.detail ?? [];
      const title = key ? `${t("extName")}\n${t(key, ...subs)}` : t("extName");
      const ignore = () => {};
      // The tab may have closed or navigated since the page sent its state.
      action?.setBadgeText?.({ tabId, text: badge.text })?.catch(ignore);
      action?.setBadgeBackgroundColor?.({ tabId, color: badge.color })?.catch(ignore);
      action?.setTitle?.({ tabId, title })?.catch(ignore);
    };

    browser.runtime.onMessage.addListener((msg: BackgroundRequest & { target?: string }, sender, sendResponse) => {
      if (msg.target) return false;
      if (msg.type === "page-state") {
        if (sender.tab?.id !== undefined && sender.frameId === 0) showBadge(sender.tab.id, msg.state);
        return false;
      }
      const run = async () => {
        if (msg.type === "settings-update") return changeSettings(() => msg.patch);
        if (msg.type === "site-rule") return changeSettings((s) => withSiteRule(s, msg.hostname, msg.rule));
        if (msg.type === "language-rule") return changeSettings((s) => withLanguageRule(s, msg.lang, msg.on));
        await ready;
        switch (msg.type) {
          case "local-status":
            return localHost.status();
          case "local-download":
            return localHost.download();
          case "local-benchmark":
            return localHost.benchmark(BENCHMARK_COUNTS);
          case "cache-clear":
            return cacheClear();
        }
      };
      respond(run(), sendResponse);
      return true;
    });

    const menus = browser.contextMenus;
    if (menus) {
      const items: (Parameters<typeof menus.create>[0] & { id: ContentCommand["type"] })[] = [
        { id: "translate-selection", title: t("commandTranslateSelection"), contexts: ["selection"] },
        { id: "pick-element", title: t("commandPickElement"), contexts: ["page"] },
        { id: "translate-page", title: t("translatePage"), contexts: ["page"] },
        { id: "restore", title: t("showOriginal"), contexts: ["page"] },
      ];
      const install = () => menus.removeAll().then(() => items.forEach((item) => menus.create(item)));
      // Firefox keeps the menus of a persistent background page only until the browser quits.
      if (import.meta.env.FIREFOX) void install();
      else browser.runtime.onInstalled.addListener(install);
      menus.onClicked.addListener((info, tab) => {
        if (tab?.id === undefined) return;
        const cmd = { type: info.menuItemId } as ContentCommand;
        sendToTab(tab.id, cmd).catch(() => {});
      });
    }

    browser.commands?.onCommand.addListener(async (command, tab) => {
      const tabId = tab?.id ?? (await browser.tabs.query({ active: true, currentWindow: true }))[0]?.id;
      if (tabId === undefined) return;
      const send = (cmd: ContentCommand) => sendToTab(tabId, cmd);
      try {
        if (command === "toggle-page") {
          const state = await send({ type: "get-state" });
          await send({ type: state?.active ? "restore" : "translate-page" });
        } else if (command === "translate-selection" || command === "pick-element") {
          await send({ type: command });
        }
      } catch {}
    });
  },
});
