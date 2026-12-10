import type { browser } from "wxt/browser";
import type { BrowserContext, Page, Worker } from "@playwright/test";
import { command, configure, expect, message, test } from "./fixtures";

declare const chrome: typeof browser;

/** Opened in a tab, the popup would take itself for the active tab, so it is shown `page`'s. */
async function openPopup(context: BrowserContext, background: Worker, page: Page): Promise<Page> {
  const tab = await background.evaluate(async (url) => (await chrome.tabs.query({ url }))[0]!, page.url());
  const popup = await context.newPage();
  await popup.addInitScript((tab) => {
    chrome.tabs.query = async () => [tab];
  }, tab);
  await popup.goto(`chrome-extension://${new URL(background.url()).host}/popup.html`);
  return popup;
}

test("translates a page in place, keeping links and skipping code, and restores the exact original", async ({ page, background, server }) => {
  await configure(background, server);
  const body = `<h1>Getting started</h1><p>Read the <a href="/guide">guide</a> first.</p><ul><li>One</li><li>Two</li></ul><pre>npm install</pre>`;
  await page.goto(server.page("/basic.html", body));
  const original = await page.locator("body").innerHTML();

  await command(background, page, { type: "translate-page" });
  await expect(page.locator("h1")).toHaveText("[ja] Getting started");
  await expect(page.locator("p")).toHaveText("[ja] Read the guide first.");
  await expect(page.locator("p a")).toHaveAttribute("href", "/guide");
  await expect(page.locator("li")).toHaveText(["[ja] One", "[ja] Two"]);
  await expect(page.locator("pre")).toHaveText("npm install");
  expect(server.received.map((c) => c.text)).not.toContain("npm install");

  await command(background, page, { type: "restore" });
  await expect.poll(() => page.locator("body").innerHTML()).toBe(original);
});

test("translates text the page adds later, in the light DOM and in open shadow roots", async ({ page, background, server }) => {
  await configure(background, server);
  await page.goto(server.page("/dynamic.html", `<p>Initial text</p>`));
  await command(background, page, { type: "translate-page" });
  await expect(page.locator("p")).toHaveText("[ja] Initial text");

  await page.evaluate(() => {
    const added = document.createElement("p");
    added.id = "added";
    added.textContent = "Loaded later";
    document.body.append(added);
    const host = document.createElement("x-card");
    document.body.append(host);
    host.attachShadow({ mode: "open" }).innerHTML = `<p>Inside a component</p>`;
  });
  await expect(page.locator("#added")).toHaveText("[ja] Loaded later");
  await expect(page.locator("x-card p")).toHaveText("[ja] Inside a component");
});

test("uses the target language from the latest settings", async ({ page, background, server }) => {
  await configure(background, server);
  await page.goto(server.page("/settings.html", `<p>Hello there</p>`));
  await command(background, page, { type: "translate-page" });
  await expect(page.locator("p")).toHaveText("[ja] Hello there");
  await command(background, page, { type: "restore" });

  await configure(background, server, { targetLang: "fr" });
  await command(background, page, { type: "translate-page" });
  await expect(page.locator("p")).toHaveText("[fr] Hello there");
});

test("translates through the chat endpoint for a model that is not PLaMo", async ({ page, background, server }) => {
  server.models = ["qwen3:8b"];
  await configure(background, server);
  await page.goto(server.page("/chat.html", `<p>Read the <a href="/guide">guide</a> first.</p>`));
  await command(background, page, { type: "translate-page" });
  await expect(page.locator("p")).toHaveText("[Japanese] Read the guide first.");
  await expect(page.locator("p a")).toHaveAttribute("href", "/guide");
  expect(server.received.map((c) => c.api)).toEqual(["chat"]);
});

test("leaves a paragraph untouched when the answer's placeholders do not fit", async ({ page, background, server }) => {
  server.answer = (text) => `[ja] ${text.replace(/<x0>.*<\/x0>/, "<x0/>")}`;
  await configure(background, server);
  await page.goto(server.page("/broken.html", `<p>Read the <a href="/guide">guide</a> first.</p><p>Plain text</p>`));
  const paragraph = await page.locator("p").first().innerHTML();
  await command(background, page, { type: "translate-page" });
  await expect(page.locator("p").nth(1)).toHaveText("[ja] Plain text");
  await expect.poll(() => server.received.length).toBe(2);
  await expect(page.locator("p").first()).toHaveJSProperty("innerHTML", paragraph);
});

test("reports paragraphs that failed and translates them on retry", async ({ page, background, server }) => {
  server.answer = () => "<x9>broken";
  await configure(background, server);
  await page.goto(server.page("/retry.html", `<p>Read the <a href="/guide">guide</a> first.</p>`));
  await command(background, page, { type: "translate-page" });
  await expect
    .poll(() => command(background, page, { type: "get-state" }))
    .toEqual({ active: true, pending: 0, engines: [], lastError: "the translation's placeholders do not fit the source" });

  server.answer = undefined;
  expect(await command(background, page, { type: "retry" })).toEqual({ active: true, pending: 1, engines: [] });
  await expect(page.locator("p")).toHaveText("[ja] Read the guide first.");
  expect(await command(background, page, { type: "get-state" })).toEqual({ active: true, pending: 0, engines: ["server"] });
});

test("shows the tab's progress, failures and completion on the toolbar badge", async ({ page, background, server }) => {
  const badge = () =>
    background.evaluate(async (url) => {
      const [tab] = await chrome.tabs.query({ url });
      return chrome.action.getBadgeText({ tabId: tab!.id! });
    }, page.url());
  await configure(background, server);
  await page.goto(server.page("/badge.html", `<p>First</p><p>Second</p>`));
  expect(await badge()).toBe("");

  server.hold();
  await command(background, page, { type: "translate-page" });
  await expect.poll(badge).toBe("2");
  server.answer = () => "<x9>broken";
  server.release();
  await expect.poll(badge).toBe("!");

  server.answer = undefined;
  await command(background, page, { type: "retry" });
  await expect.poll(badge).toBe("✓");
  await command(background, page, { type: "restore" });
  await expect.poll(badge).toBe("");
});

test("names the server that translated the page in the popup", async ({ context, page, background, server }) => {
  await configure(background, server);
  await page.goto(server.page("/engine.html", `<p>Hello there</p>`));
  await command(background, page, { type: "translate-page" });
  await expect(page.locator("p")).toHaveText("[ja] Hello there");

  const popup = await openPopup(context, background, page);
  await expect(popup.locator("#engine")).toHaveText(await message(popup, "translatedByServer", new URL(server.url).host));
});

const ENGLISH_ARTICLE = `<p>The weather was pleasant this morning, so we walked along the river and stopped for coffee at a small cafe near the old bridge before heading back home.</p>`;

test("translates a page on load when its language is marked always, unless its site is marked never", async ({ page, background, server }) => {
  await configure(background, server, { alwaysTranslateLanguages: ["en"] });
  await page.goto(server.page("/language-rule.html", ENGLISH_ARTICLE));
  await expect(page.locator("p")).toHaveText(/^\[ja\] /);
  expect((await command(background, page, { type: "get-state" })).pageLang).toBe("en");

  await configure(background, server, { alwaysTranslateLanguages: ["en"], neverTranslate: ["127.0.0.1"] });
  const received = server.received.length;
  await page.reload();
  // The content script decides whether to translate on load before it answers any command.
  expect(await command(background, page, { type: "get-state" })).toMatchObject({ active: false, pageLang: "en" });
  expect(server.received).toHaveLength(received);
});

test("translates a page marked by its language from that language, not the configured source", async ({ page, background, server }) => {
  await configure(background, server, { alwaysTranslateLanguages: ["fr"], sourceLang: "en" });
  await page.goto(
    server.page(
      "/french.html",
      `<p>Ce matin, il faisait beau, alors nous avons marché le long de la rivière et nous nous sommes arrêtés pour prendre un café près du vieux pont.</p>`,
    ),
  );
  await expect(page.locator("p")).toHaveText(/^\[ja\] /);
  expect(server.received.map((c) => c.sourceLang)).toEqual(["fr"]);
});

test("offers to always translate the page's language only while it differs from the target", async ({ context, page, background, server }) => {
  await configure(background, server);
  await page.goto(server.page("/offer.html", ENGLISH_ARTICLE));
  const popup = await openPopup(context, background, page);
  const box = popup.locator("#language-rule");
  await expect(box).toBeVisible();
  await popup.locator("#target").selectOption("en");
  await expect(box).toBeHidden();
  await popup.locator("#target").selectOption("ja");
  await expect(box).toBeVisible();
});

test("does not translate a site marked always while its page is in the target language", async ({ page, background, server }) => {
  await configure(background, server, { alwaysTranslate: ["127.0.0.1"], targetLang: "en" });
  await page.goto(server.page("/always-target.html", ENGLISH_ARTICLE));
  expect(await command(background, page, { type: "get-state" })).toMatchObject({ active: false, pageLang: "en" });
  expect(server.received).toHaveLength(0);
});

test("does not translate a page already in the target language on load", async ({ page, background, server }) => {
  await configure(background, server, { alwaysTranslateLanguages: ["en"], targetLang: "en" });
  await page.goto(server.page("/target-language.html", ENGLISH_ARTICLE));
  expect(await command(background, page, { type: "get-state" })).toMatchObject({ active: false, pageLang: "en" });
  expect(server.received).toHaveLength(0);
});

test("translates the page again when the target language changes", async ({ page, background, server }) => {
  await configure(background, server);
  await page.goto(server.page("/switch.html", `<p id="first">First</p>`));
  await command(background, page, { type: "translate-page" });
  await expect(page.locator("#first")).toHaveText("[ja] First");

  await configure(background, server, { targetLang: "fr" });
  await expect(page.locator("#first")).toHaveText("[fr] First");
  await page.evaluate(() => document.body.insertAdjacentHTML("beforeend", `<p id="second">Second</p>`));
  await expect(page.locator("#second")).toHaveText("[fr] Second");
});

test("follows text a framework updates after translating it, and restores the updated original", async ({ page, background, server }) => {
  await configure(background, server);
  const body = `<p id="held">3 comments</p><p id="inline">Read <a href="#">3 items</a> now</p>`;
  await page.goto(server.page("/live.html", body));
  // Frameworks keep the text nodes they rendered and update those in place.
  await page.evaluate(() => {
    Object.assign(window, {
      held: document.getElementById("held")!.firstChild,
      inline: document.querySelector("#inline a")!.firstChild,
    });
  });
  await command(background, page, { type: "translate-page" });
  await expect(page.locator("#inline")).toHaveText("[ja] Read 3 items now");
  const requests = server.received.length;

  await page.evaluate(() => {
    const w = window as unknown as { held: Text; inline: Text };
    w.held.data = "5 comments";
    w.inline.data = "5 items";
  });
  await expect(page.locator("#held")).toHaveText("[ja] 5 comments");
  await expect(page.locator("#inline")).toHaveText("[ja] Read 5 items now");
  expect(server.received.length - requests).toBe(2);

  await command(background, page, { type: "restore" });
  await expect(page.locator("#held")).toHaveText("5 comments");
  await expect(page.locator("#inline")).toHaveText("Read 5 items now");
  await expect(page.locator("#inline a")).toHaveAttribute("href", "#");
});
