import path from "node:path";
import { test as base, chromium, type BrowserContext, type Page, type Worker } from "@playwright/test";
import type { browser } from "wxt/browser";
import type { ContentCommand, ContentState } from "../src/lib/messages";
import type { Settings } from "../src/lib/settings";
import { FakeServer, useFakeServer } from "./fake-server";

declare const chrome: typeof browser;

const EXTENSION = path.resolve(import.meta.dirname, "../.output/chrome-mv3");

export const test = base.extend<{ context: BrowserContext; background: Worker; server: FakeServer }>({
  server: ({}, use) => useFakeServer(use),
  context: async ({}, use) => {
    // The full Chromium build: the headless shell cannot load extensions.
    const context = await chromium.launchPersistentContext("", {
      channel: "chromium",
      args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`],
    });
    await use(context);
    await context.close();
  },
  background: async ({ context }, use) => {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    await use(worker);
  },
});

export { expect } from "@playwright/test";

/** Opens the options page once it has read the settings and listens for changes. */
export async function openOptions(context: BrowserContext, background: Worker): Promise<Page> {
  const options = await context.newPage();
  await options.goto(`chrome-extension://${new URL(background.url()).host}/options.html`);
  await options.locator("body[data-ready]").waitFor({ state: "attached" });
  return options;
}

/** The extension's message `name` in the browser's language. */
export function message(
  page: Page,
  name: Parameters<typeof chrome.i18n.getMessage>[0],
  ...substitutions: string[]
): Promise<string> {
  return page.evaluate(([name, subs]) => chrome.i18n.getMessage(name, subs), [name, substitutions] as const);
}

/**
 * Points the extension at the fake server; engine "server" keeps WebGPU out of the picture.
 * The extension fills in defaults for whatever is left out.
 */
export async function configure(background: Worker, server: FakeServer, patch: Partial<Settings> = {}): Promise<void> {
  const settings: Partial<Settings> = { serverUrl: server.url, engine: "server", ...patch };
  await background.evaluate(async (s) => {
    // The background's own storage listener was registered first, so once this one fires the
    // new settings are in force; resolving on set() alone let a request race ahead to the old server.
    const applied = new Promise<void>((resolve) => {
      const listener = () => {
        chrome.storage.onChanged.removeListener(listener);
        resolve();
      };
      chrome.storage.onChanged.addListener(listener);
    });
    await chrome.storage.sync.set({ settings: s });
    await Promise.race([applied, new Promise((r) => setTimeout(r, 1_000))]);
  }, settings);
}

/** Sends a command to the page's content script, the way the popup and context menu do. */
export async function command(background: Worker, page: Page, cmd: ContentCommand): Promise<ContentState> {
  return background.evaluate(
    async ({ url, cmd }) => {
      const [tab] = await chrome.tabs.query({ url });
      // The content script runs at document_idle and may not be listening yet.
      for (let attempt = 0; ; attempt++) {
        try {
          return (await chrome.tabs.sendMessage(tab!.id!, cmd)) as ContentState;
        } catch (e) {
          if (attempt > 50) throw e;
          await new Promise((r) => setTimeout(r, 100));
        }
      }
    },
    { url: page.url(), cmd },
  );
}
