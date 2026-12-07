import { expect, test } from "./fixtures";

test("tests the server URL just typed, before the edit is saved", async ({ context, background, server }) => {
  const options = await context.newPage();
  await options.goto(`chrome-extension://${new URL(background.url()).host}/options.html`);
  // The page reads the settings before it listens; the local model status comes after.
  await expect(options.locator("#local-status")).not.toHaveText("Checking…");
  await options.locator("#server-url").fill(server.url);
  await options.locator("#test").click();
  await expect(options.locator("#test-result")).toHaveText("Connected: fake-plamo-translate");
});
