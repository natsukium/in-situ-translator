import { test as base } from "@playwright/test";
import type { ContentCommand } from "../../src/lib/messages";
import type { Settings } from "../../src/lib/settings";
import { FakeServer, useFakeServer } from "../fake-server";
import { ADDON_UUID, Gecko } from "../webdriver";

/**
 * Firefox with the extension installed, driven over WebDriver: Playwright's Firefox
 * cannot load extensions. Extension APIs are called from the options page, which keeps
 * one tab; the page under test lives in another.
 */
export class Firefox {
  private constructor(
    private readonly gecko: Gecko,
    private readonly optionsTab: string,
    private pageTab: string,
  ) {}

  static async launch({ headless }: { headless: boolean }): Promise<Firefox> {
    const gecko = await Gecko.start({
      binary: process.env.FIREFOX,
      args: headless ? ["-headless"] : [],
      // Firefox 162 on macOS exposes no adapter without force-enabled, even with the blocklist ignored.
      prefs: { "dom.webgpu.enabled": true, "gfx.webgpu.ignore-blocklist": true, "gfx.webgpu.force-enabled": true },
    });
    await gecko.chrome(
      `gBrowser.selectedTab = gBrowser.addTab(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });`,
      `moz-extension://${ADDON_UUID}/options.html`,
    );
    const [pageTab, optionsTab] = await gecko.call<string[]>("GET", "/window/handles");
    const firefox = new Firefox(gecko, optionsTab!, pageTab!);
    // The options page may still be loading, and its extension APIs with it; until it is
    // ready it would not save a change.
    for (let attempt = 0; ; attempt++) {
      const ready = await firefox.extension(async () => document.body?.dataset.ready !== undefined).catch(() => false);
      if (ready) break;
      if (attempt > 50) throw new Error("the options page never became ready");
      await new Promise((r) => setTimeout(r, 100));
    }
    return firefox;
  }

  close(): Promise<void> {
    return this.gecko.close();
  }

  /** Runs `fn` in the options page, where `browser` is the extension API. */
  async extension<A extends unknown[], T>(fn: (...args: A) => Promise<T>, ...args: A): Promise<T> {
    await this.gecko.call("POST", "/window", { handle: this.optionsTab });
    return this.gecko.run(fn, ...args);
  }

  /** Asks the background, as the options page does, and unwraps its `{ ok, value }` reply. */
  async ask<T>(type: string): Promise<T> {
    return this.extension(async (type) => {
      const res = await browser.runtime.sendMessage({ type });
      if (!res.ok) throw new Error(res.error);
      return res.value;
    }, type);
  }

  async configure(server: FakeServer, patch: Partial<Settings> = {}): Promise<void> {
    const settings: Partial<Settings> = { serverUrl: server.url, engine: "server", ...patch };
    await this.extension(async (s) => {
      // Listening in the background page, after its own listener: once this one fires, the
      // background uses the new settings. Resolving on set() let a request reach the old server.
      const background = (await browser.runtime.getBackgroundPage()) as unknown as { browser: typeof browser } | null;
      const applied = new Promise<void>((resolve) => {
        const listener = () => {
          background!.browser.storage.onChanged.removeListener(listener);
          resolve();
        };
        background!.browser.storage.onChanged.addListener(listener);
      });
      await browser.storage.sync.set({ settings: s });
      await applied;
    }, settings);
  }

  async goto(url: string): Promise<void> {
    await this.onPage();
    await this.gecko.goto(url);
  }

  async back(): Promise<void> {
    await this.onPage();
    await this.gecko.call("POST", "/back", {});
  }

  /** Closes the page's tab and opens a fresh one in its place. */
  async reopenPage(): Promise<void> {
    await this.onPage();
    await this.gecko.call("DELETE", "/window");
    await this.gecko.call("POST", "/window", { handle: this.optionsTab });
    this.pageTab = (await this.gecko.call<{ handle: string }>("POST", "/window/new", { type: "tab" })).handle;
  }

  async text(selector: string): Promise<string> {
    await this.onPage();
    return this.gecko.text(selector);
  }

  /** Sends a command to the page's content script, the way the popup and context menu do. */
  async command(cmd: ContentCommand): Promise<void> {
    await this.onPage();
    const url = await this.gecko.call<string>("GET", "/url");
    await this.extension(
      async (url, cmd) => {
        // tabs.query's url patterns do not match an origin with a port.
        const tab = (await browser.tabs.query({})).find((t) => t.url === url);
        // The content script runs at document_idle and may not be listening yet.
        for (let attempt = 0; ; attempt++) {
          try {
            await browser.tabs.sendMessage(tab!.id!, cmd);
            return;
          } catch (e) {
            if (attempt > 50) throw e;
            await new Promise((r) => setTimeout(r, 100));
          }
        }
      },
      url,
      cmd,
    );
  }

  private async onPage(): Promise<void> {
    await this.gecko.call("POST", "/window", { handle: this.pageTab });
  }
}

export const test = base.extend<{ server: FakeServer; firefox: Firefox; webgpu: boolean }>({
  // Firefox exposes no WebGPU adapter in headless mode.
  webgpu: [false, { option: true }],
  server: ({}, use) => useFakeServer(use),
  firefox: async ({ webgpu }, use) => {
    const firefox = await Firefox.launch({ headless: !webgpu });
    await use(firefox);
    await firefox.close();
  },
});

export { expect } from "@playwright/test";
