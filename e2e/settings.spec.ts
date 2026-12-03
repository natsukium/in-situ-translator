import { expect, test } from "./fixtures";

declare const chrome: typeof import("wxt/browser").browser;

test("saves changes made one after another in the settings page, through the background", async ({ context, background }) => {
  const options = await context.newPage();
  await options.goto(`chrome-extension://${new URL(background.url()).host}/options.html`);
  // The page reads the settings before it listens; the local model status comes after.
  // Before the script localizes it, the status still shows the English text.
  const checking = ["Checking…", await options.evaluate(() => chrome.i18n.getMessage("checking"))];
  await expect.poll(async () => checking.includes((await options.locator("#local-status").textContent()) ?? "")).toBe(false);
  await options.locator("#server-url").fill("http://127.0.0.1:1/");
  await options.locator("#concurrency").fill("3");
  await options.locator("#concurrency").blur();
  await expect
    .poll(() => background.evaluate(async () => (await chrome.storage.sync.get("settings")).settings))
    .toMatchObject({ serverUrl: "http://127.0.0.1:1/", concurrency: 3 });
});
