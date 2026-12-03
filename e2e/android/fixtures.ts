import { test as base } from "@playwright/test";
import type { Settings } from "../../src/lib/settings";
import { FakeServer, useFakeServer } from "../fake-server";
import { ADDON_UUID, elementId, Gecko } from "../webdriver";
import { adb, byDescription, byId, device, Screen, type View } from "./device";

const PACKAGE = "org.mozilla.firefox";

/**
 * Firefox for Android with the extension installed, driven over WebDriver through geckodriver
 * and, for what WebDriver cannot reach (the app's menus and the popup), through the screen.
 * The app has one tab: the options page is loaded into it to change settings, then the page
 * under test.
 */
export class Fenix {
  private constructor(
    private readonly gecko: Gecko,
    private readonly screen: Screen,
  ) {}

  static async launch(serial: string): Promise<Fenix> {
    const gecko = await Gecko.start({
      androidPackage: PACKAGE,
      androidDeviceSerial: serial,
      // Fenix skips its onboarding for a performance test. Without it, the welcome
      // screens cover the tab, whose web view then stays 0x0 and sees no layout. These
      // replace geckodriver's default intent, so they must open a tab themselves: on the
      // home screen alone, the session never starts.
      androidIntentArguments: ["-a", "android.intent.action.VIEW", "-d", "about:blank", "--ez", "performancetest", "true"],
    });
    const screen = new Screen(serial);
    await screen.tapView(await screen.waitFor(byId(`${PACKAGE}:id/confirm_button`), '"extension was added" prompt'));
    return new Fenix(gecko, screen);
  }

  close(): Promise<void> {
    return this.gecko.close();
  }

  /** Loads the options page into the tab and runs `fn` there, where `browser` is the extension API. */
  async extension<A extends unknown[], T>(fn: (...args: A) => Promise<T>, ...args: A): Promise<T> {
    const options = `moz-extension://${ADDON_UUID}/options.html`;
    if ((await this.gecko.call<string>("GET", "/url")) !== options) {
      await this.gecko.chrome(
        `const tab = Services.wm.getMostRecentWindow("navigator:geckoview").document.querySelector("browser");
          tab.fixupAndLoadURIString(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });`,
        options,
      );
    }
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.gecko.run(fn, ...args);
      } catch (e) {
        // Until the options page has loaded, the script runs in the previous page without `browser`.
        if (attempt > 50) throw e;
        await new Promise((r) => setTimeout(r, 200));
      }
    }
  }

  async configure(server: FakeServer, patch: Partial<Settings> = {}): Promise<void> {
    const settings: Partial<Settings> = { serverUrl: server.url, engine: "server", ...patch };
    await this.extension(async (s) => browser.storage.sync.set({ settings: s }), settings);
  }

  goto(url: string): Promise<void> {
    return this.gecko.goto(url);
  }

  text(selector: string): Promise<string> {
    return this.gecko.text(selector);
  }

  async html(selector: string): Promise<string> {
    return this.gecko.call<string>("GET", `/element/${await this.gecko.element(selector)}/property/innerHTML`);
  }

  /**
   * Touches the screen where the given part of an element is drawn: `at` is a fraction of its
   * box, from its top-left corner.
   */
  async touch(selector: string, at: { x: number; y: number } = { x: 0.5, y: 0.5 }): Promise<void> {
    const box = await this.gecko.call<{ x: number; y: number; width: number; height: number; scale: number }>("POST", "/execute/sync", {
      script: `const r = document.querySelector(arguments[0]).getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height, scale: devicePixelRatio * visualViewport.scale };`,
      args: [selector],
    });
    const web = await this.screen.waitFor(byId(`${PACKAGE}:id/engineView`), "web view");
    await this.screen.tap(web.bounds.left + (box.x + box.width * at.x) * box.scale, web.bounds.top + (box.y + box.height * at.y) * box.scale);
  }

  /** The text of the original-text tooltip while it is shown. */
  async tooltip(): Promise<string | undefined> {
    const shadow = elementId(await this.gecko.call("GET", `/element/${await this.gecko.element("insitu-tooltip")}/shadow`));
    const tip = elementId(await this.gecko.call("POST", `/shadow/${shadow}/element`, { using: "css selector", value: ".tip" }));
    if (!(await this.gecko.call<boolean>("GET", `/element/${tip}/displayed`))) return undefined;
    return this.gecko.call<string>("GET", `/element/${tip}/text`);
  }

  /** Opens the extension's popup the way a user does: main menu, Extensions, the extension. */
  async openPopup(): Promise<Popup> {
    await this.screen.tapView(await this.screen.waitFor(byDescription("More options"), "main menu button"));
    const extensions = await this.screen.waitFor(byId("mainMenu.extensions"), "Extensions menu item");
    if (/Collapsed/.test(extensions.description)) await this.screen.tapView(extensions);
    await this.screen.tapView(
      await this.screen.waitFor((v) => v.id === "webExtension.item" && v.description === "In Situ Translator", "In Situ Translator menu item"),
    );
    // The label names the site once the popup has read the tab and settings, after it has
    // started listening to its buttons.
    const { views } = await this.screen.waitForScreen((v) => /^Always translate (?!this site)/.test(v.text), "popup naming the site");
    return new Popup(this.screen, views.find(byId("toggle"))!);
  }
}

/**
 * The popup, which Fenix shows as a full-screen sheet whose web content uiautomator reads:
 * an element's id is its view's resource id. Each read of the screen takes about two seconds.
 */
export class Popup {
  constructor(
    private readonly screen: Screen,
    /** The translate / show original button as the popup opened. */
    readonly toggle: View,
  ) {}

  async label(id: string): Promise<string> {
    return (await this.screen.waitFor(byId(id), `#${id} in the popup`)).text;
  }

  async tap(view: View): Promise<void> {
    await this.screen.tapView(view);
  }

  async close(): Promise<void> {
    await this.screen.back();
  }
}

export const test = base.extend<{ server: FakeServer; fenix: Fenix }>({
  server: ({}, use) => useFakeServer(use),
  fenix: async ({ server }, use, testInfo) => {
    const found = device();
    if ("skip" in found) return testInfo.skip(true, found.skip);
    // The device reaches the fake server, pages and API alike, at the same address as the host.
    const port = new URL(server.url).port;
    await adb("-s", found.serial, "reverse", `tcp:${port}`, `tcp:${port}`);
    const fenix = await Fenix.launch(found.serial);
    await use(fenix);
    await fenix.close();
    await adb("-s", found.serial, "reverse", "--remove", `tcp:${port}`).catch(() => {});
  },
});

export { expect } from "@playwright/test";
