import { expect, test } from "./fixtures";

declare const chrome: typeof import("wxt/browser").browser;

test("tests the server URL just typed, before the edit is saved", async ({ context, background, server }) => {
  const options = await context.newPage();
  await options.goto(`chrome-extension://${new URL(background.url()).host}/options.html`);
  // The page reads the settings before it listens; the local model status comes after.
  // Before the script localizes it, the status still shows the English text.
  const checking = ["Checking…", await options.evaluate(() => chrome.i18n.getMessage("checking"))];
  await expect.poll(async () => checking.includes((await options.locator("#local-status").textContent()) ?? "")).toBe(false);
  await options.locator("#server-url").fill(server.url);
  await options.locator("#test").click();
  const connected = await options.evaluate(() => chrome.i18n.getMessage("connected", "fake-plamo-translate"));
  await expect(options.locator("#test-result")).toHaveText(connected);
});
