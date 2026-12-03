import { expect, test } from "./fixtures";

test("tests the server URL just typed in the options page, from the page itself", async ({ firefox, server }) => {
  const { result, expected } = await firefox.extension(async (url) => {
    const message = (name: "checking" | "connecting" | "connected", sub?: string) => browser.i18n.getMessage(name, sub);
    // The page reads the settings before it listens; the local model status comes after.
    const status = document.querySelector("#local-status")!;
    for (let attempt = 0; attempt < 100 && ["Checking…", message("checking")].includes(status.textContent ?? ""); attempt++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    document.querySelector<HTMLInputElement>("#server-url")!.value = url;
    document.querySelector<HTMLButtonElement>("#test")!.click();
    const out = document.querySelector("#test-result")!;
    for (let attempt = 0; attempt < 100 && out.textContent === message("connecting"); attempt++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    return { result: out.textContent, expected: message("connected", "fake-plamo-translate") };
  }, server.url);
  expect(result).toBe(expected);
});
