import type { BrowserContext, Worker } from "@playwright/test";
import type { browser } from "wxt/browser";
import { LOCAL_MODEL_URL } from "../src/lib/local/model";
import { command, configure, expect, openOptions, test } from "./fixtures";
import { localModel, NO_MODEL } from "./model";

declare const chrome: typeof browser;

const MODEL = localModel();
const JAPANESE = /[぀-ヿ一-鿿]/;
/** No server listens on the discard port, so every request to it is refused. */
const UNREACHABLE = "http://127.0.0.1:9";

test.skip(!MODEL, NO_MODEL);
test.setTimeout(10 * 60_000);

/** Downloads the model through the options page's channel, serving Hugging Face from the local file. */
async function downloadModel(context: BrowserContext, background: Worker): Promise<(type: string) => Promise<unknown>> {
  await context.route("https://huggingface.co/**", (route) =>
    route.request().url() === LOCAL_MODEL_URL ? route.fulfill({ path: MODEL! }) : route.fulfill({ status: 404 }),
  );
  const options = await openOptions(context, background);
  const ask = (type: string) =>
    options.evaluate(async (type) => {
      const res = await chrome.runtime.sendMessage({ type });
      if (!res.ok) throw new Error(res.error);
      return res.value;
    }, type);
  expect(await ask("local-status")).toMatchObject({ webgpu: true, cached: false });
  await ask("local-download");
  expect(await ask("local-status")).toMatchObject({ cached: true });
  return ask;
}

test("downloads the model and translates a page on WebGPU with no server", async ({ context, page, background, server }) => {
  await downloadModel(context, background);
  await configure(background, server, { engine: "local", serverUrl: UNREACHABLE });
  await page.goto(server.page("/local.html", `<h1>The weather is nice today.</h1>`));
  await command(background, page, { type: "translate-page" });
  await expect(page.locator("h1")).toHaveText(JAPANESE, { timeout: 120_000 });
  expect(server.received).toHaveLength(0);
});

test("falls back to the in-browser model when the server is unreachable in auto mode", async ({ context, page, background, server }) => {
  await downloadModel(context, background);
  await configure(background, server, { engine: "auto", serverUrl: UNREACHABLE });
  await page.goto(server.page("/fallback.html", `<h1>The weather is nice today.</h1>`));
  await command(background, page, { type: "translate-page" });
  await expect(page.locator("h1")).toHaveText(JAPANESE, { timeout: 120_000 });
  expect((await command(background, page, { type: "get-state" })).engines).toEqual(["fallback"]);
});

test("translates again after a page is closed in the middle of a generation", async ({ context, page, background, server }) => {
  await downloadModel(context, background);
  await configure(background, server, { engine: "local", serverUrl: UNREACHABLE });
  const long = Array(30)
    .fill("The extension observes DOM mutations and sends visible text to the translation engine.")
    .join(" ");
  await page.goto(server.page("/long.html", `<p>${long}</p>`));
  await command(background, page, { type: "translate-page" });
  // The engine loads in a few seconds; the paragraph takes far longer than this to generate.
  await page.waitForTimeout(8_000);
  await expect(page.locator("p")).toHaveText(long);
  await page.close();

  const next = await context.newPage();
  await next.goto(server.page("/after.html", `<h1>The weather is nice today.</h1>`));
  await command(background, next, { type: "translate-page" });
  // The engine runs one request at a time: had the closed page's generation kept going, this
  // would wait out its ~2000 tokens, close to a minute.
  await expect(next.locator("h1")).toHaveText(JAPANESE, { timeout: 15_000 });
});
