import { expect, test } from "./fixtures";

declare const chrome: typeof import("wxt/browser").browser;

test("saves changes made one after another in the settings page, through the background", async ({ context, background }) => {
  const options = await context.newPage();
  await options.goto(`chrome-extension://${new URL(background.url()).host}/options.html`);
  // The page reads the settings before it listens; the local model status comes after.
  await expect(options.locator("#local-status")).not.toHaveText("Checking…");
  await options.locator("#server-url").fill("http://127.0.0.1:1/");
  await options.locator("#concurrency").fill("3");
  await options.locator("#concurrency").blur();
  await expect
    .poll(() => background.evaluate(async () => (await chrome.storage.sync.get("settings")).settings))
    .toMatchObject({ serverUrl: "http://127.0.0.1:1/", concurrency: 3 });
});
