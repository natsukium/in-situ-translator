import { expect, test } from "./fixtures";

test("tests the server URL just typed in the options page, from the page itself", async ({ firefox, server }) => {
  const { result, expected } = await firefox.extension(async (url) => {
    const connecting = browser.i18n.getMessage("connecting");
    document.querySelector<HTMLInputElement>("#server-url")!.value = url;
    document.querySelector<HTMLButtonElement>("#test")!.click();
    const out = document.querySelector("#test-result")!;
    for (let attempt = 0; attempt < 100 && out.textContent === connecting; attempt++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    return { result: out.textContent, expected: browser.i18n.getMessage("connected", "fake-plamo-translate") };
  }, server.url);
  expect(result).toBe(expected);
});
