import { expect, test } from "./fixtures";

test("tests the server URL just typed in the options page, from the page itself", async ({ firefox, server }) => {
  const result = await firefox.extension(async (url) => {
    // The page reads the settings before it listens; the local model status comes after.
    const status = document.querySelector("#local-status")!;
    for (let attempt = 0; attempt < 100 && status.textContent === "Checking…"; attempt++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    document.querySelector<HTMLInputElement>("#server-url")!.value = url;
    document.querySelector<HTMLButtonElement>("#test")!.click();
    const out = document.querySelector("#test-result")!;
    for (let attempt = 0; attempt < 100 && out.textContent === "Connecting…"; attempt++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    return out.textContent;
  }, server.url);
  expect(result).toBe("Connected: fake-plamo-translate");
});
