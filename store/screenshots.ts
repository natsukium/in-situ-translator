/**
 * Takes the store screenshots (1280x800) with the built Chromium extension translating a demo
 * article on the real in-browser model, and renders the small promo tile. Needs `pnpm build` and
 * `pnpm fetch:model` first.
 */
import fs from "node:fs";
import path from "node:path";
import { chromium, type Page, type Worker } from "@playwright/test";
import type { browser } from "wxt/browser";
import { FakeServer } from "../e2e/fake-server.ts";
import { localModel, NO_MODEL } from "../e2e/model.ts";
import { LOCAL_MODEL_URL } from "../src/lib/local/model.ts";

declare const chrome: typeof browser;

const ROOT = path.resolve(import.meta.dirname, "..");
const EXTENSION = path.join(ROOT, ".output/chrome-mv3");
const OUT = path.join(ROOT, "store/screenshots");
const VIEWPORT = { width: 1280, height: 800 };
const JAPANESE = /[぀-ヿ一-鿿]/;
/** Nothing listens on the discard port, so the extension never reaches a server. */
const UNREACHABLE = "http://127.0.0.1:9";
/** Shown in the popup's "Always translate" line, so the page is served under a plausible host. */
const ARTICLE_URL = "https://field-notebook.example/stale-bread";

const ARTICLE_HEAD = `<style>
  body { margin: 0; font: 18px/1.7 Georgia, "Hiragino Mincho ProN", serif; color: #1f2328; background: #faf8f5; }
  header { border-bottom: 1px solid #e5e1da; padding: 14px 0; font: 600 15px system-ui, sans-serif; }
  header div, article { max-width: 760px; margin: 0 auto; padding: 0 24px; }
  header span { color: #8a8378; font-weight: 400; margin-left: 12px; }
  h1 { font-size: 38px; line-height: 1.25; margin: 40px 0 8px; }
  .meta { font: 14px system-ui, sans-serif; color: #8a8378; margin: 0 0 28px; }
  h2 { font-size: 24px; margin: 36px 0 8px; }
  a { color: #0969da; }
  code { font: 15px ui-monospace, Menlo, monospace; background: #efebe4; padding: 1px 5px; border-radius: 4px; }
</style>`;

const ARTICLE_BODY = `<header><div>The Field Notebook<span>Essays on everyday science</span></div></header>
<article>
  <h1>Why bread goes stale, and how to bring it back</h1>
  <p class="meta">8 min read</p>
  <p>Most people think stale bread has simply <em>dried out</em>. In fact, a loaf sealed in plastic still goes stale, because the real cause is <strong>starch retrogradation</strong>: as the crumb cools, starch molecules slowly realign into crystals and push water out.</p>
  <p>This is why a few minutes in a hot oven can revive a day-old baguette. Heat above about 60 °C melts those crystals again, and the crumb turns soft for a while. The effect is temporary, so eat the bread while it is still warm.</p>
  <h2>Storing bread at home</h2>
  <p>Surprisingly, the refrigerator is the worst place for bread: retrogradation is fastest just above freezing. Keep it at room temperature for a day or two, or slice it and freeze it, as the <a href="#">food storage guide</a> recommends.</p>
  <ul>
    <li>Wrap the loaf in a cloth to keep the crust crisp.</li>
    <li>Toast frozen slices directly, without thawing them first.</li>
  </ul>
</article>`;

const MODEL = localModel();
if (!MODEL) throw new Error(NO_MODEL);
fs.mkdirSync(OUT, { recursive: true });

const server = new FakeServer();
await server.start();
const context = await chromium.launchPersistentContext("", {
  channel: "chromium",
  viewport: VIEWPORT,
  args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`],
});

try {
  const background = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  const origin = `chrome-extension://${new URL(background.url()).host}`;

  await context.route("https://huggingface.co/**", (route) =>
    route.request().url() === LOCAL_MODEL_URL ? route.fulfill({ path: MODEL }) : route.fulfill({ status: 404 }),
  );
  const options = await context.newPage();
  await options.goto(`${origin}/options.html`);
  await options.evaluate(async () => {
    const res = await chrome.runtime.sendMessage({ type: "local-download" });
    if (!res.ok) throw new Error(res.error);
  });
  await setSettings(background, { engine: "local", serverUrl: UNREACHABLE, sourceLang: "en", targetLang: "ja" });

  const article = await (await fetch(server.page("/article.html", ARTICLE_BODY, ARTICLE_HEAD))).text();
  await context.route(ARTICLE_URL, (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: article }));
  const page = await context.newPage();
  await page.goto(ARTICLE_URL);
  await page.screenshot({ path: `${OUT}/0-original.png` });
  await sendCommand(background, page, "translate-page");
  await page.waitForFunction(
    (pattern) => [...document.querySelectorAll(":is(header, article) :is(div, span, h1, h2, p, li)")].every((el) => new RegExp(pattern).test(el.textContent ?? "")),
    JAPANESE.source,
    { timeout: 10 * 60_000 },
  );
  await page.screenshot({ path: `${OUT}/1-translated.png` });

  const hovered = page.locator("article p").nth(1);
  await hovered.hover();
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${OUT}/2-original-on-hover.png` });
  await page.mouse.move(0, 0);

  // The popup reads the active tab when it loads, so the article is brought to front first.
  const popup = await context.newPage();
  await page.bringToFront();
  await popup.setViewportSize({ width: 324, height: 400 });
  await popup.goto(`${origin}/popup.html`);
  await popup.waitForFunction(() => document.querySelector("#toggle")?.textContent === chrome.i18n.getMessage("showOriginal"));
  const popupImage = await popup.locator("body").screenshot();
  await popup.close();
  await page.evaluate((src) => {
    const img = document.createElement("img");
    img.src = src;
    img.style.cssText =
      "position:fixed;top:8px;right:16px;z-index:2147483647;border-radius:8px;box-shadow:0 8px 28px rgb(0 0 0/.3);background:#fff";
    document.body.append(img);
    return img.decode();
  }, `data:image/png;base64,${popupImage.toString("base64")}`);
  await page.screenshot({ path: `${OUT}/3-popup.png` });

  await setSettings(background, { engine: "auto", serverUrl: "http://localhost:8000" });
  await options.reload();
  await options.locator("#local-status", { hasNotText: "Checking" }).waitFor();
  await options.screenshot({ path: `${OUT}/4-settings.png`, fullPage: false });

  const promo = await context.newPage();
  await promo.setViewportSize({ width: 440, height: 280 });
  await promo.goto(`file://${path.join(ROOT, "store/promo-small.svg")}`);
  await promo.screenshot({ path: path.join(ROOT, "store/promo-small.png") });
} finally {
  await context.close();
  await server.stop();
}

async function setSettings(background: Worker, settings: Record<string, unknown>): Promise<void> {
  await background.evaluate(async (s) => {
    const current = ((await chrome.storage.sync.get("settings")).settings ?? {}) as object;
    await chrome.storage.sync.set({ settings: { ...current, ...s } });
  }, settings);
}

async function sendCommand(background: Worker, page: Page, type: string): Promise<void> {
  await background.evaluate(
    async ({ url, type }) => {
      const [tab] = await chrome.tabs.query({ url });
      for (let attempt = 0; ; attempt++) {
        try {
          await chrome.tabs.sendMessage(tab!.id!, { type });
          return;
        } catch (e) {
          if (attempt > 50) throw e;
          await new Promise((r) => setTimeout(r, 100));
        }
      }
    },
    { url: page.url(), type },
  );
}
