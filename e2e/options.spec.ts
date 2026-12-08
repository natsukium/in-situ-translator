import { expect, message, openOptions, test } from "./fixtures";

test("tests the server URL just typed, before the edit is saved", async ({ context, background, server }) => {
  const options = await openOptions(context, background);
  await options.locator("#server-url").fill(server.url);
  await options.locator("#test").click();
  await expect(options.locator("#test-result")).toHaveText(await message(options, "connected", "fake-plamo-translate"));
});
