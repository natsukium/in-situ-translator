import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { localModel, NO_MODEL } from "../model";
import { expect, test, type Firefox } from "./fixtures";

const MODEL = localModel();
const JAPANESE = /[぀-ヿ一-鿿]/;
/** No server listens on the discard port, so every request to it is refused. */
const UNREACHABLE = "http://127.0.0.1:9";
/** Where the e2e build downloads the model from; see .env.e2e. */
const MODEL_URL = new URL(
  /^WXT_LOCAL_MODEL_URL=(.*)$/m.exec(fs.readFileSync(path.resolve(import.meta.dirname, "../../.env.e2e"), "utf8"))![1]!,
);

test.skip(!MODEL, NO_MODEL);
test.setTimeout(10 * 60_000);
test.use({ webgpu: true });

let modelServer: http.Server;
test.beforeAll(async () => {
  modelServer = http.createServer((req, res) => {
    if (req.url !== MODEL_URL.pathname) return void res.writeHead(404).end();
    res.writeHead(200, { "content-length": fs.statSync(MODEL!).size, "access-control-allow-origin": "*" });
    fs.createReadStream(MODEL!).pipe(res);
  });
  await new Promise<void>((resolve) => modelServer.listen(Number(MODEL_URL.port), MODEL_URL.hostname, resolve));
});
test.afterAll(() => new Promise<void>((resolve) => modelServer.close(() => resolve())));

test.beforeEach(async ({ firefox }) => {
  expect(await firefox.ask("local-status")).toMatchObject({ webgpu: true, cached: false });
  await firefox.ask("local-download");
  expect(await firefox.ask("local-status")).toMatchObject({ cached: true });
});

test("translates a page on WebGPU in the background page with no server", async ({ firefox, server }) => {
  await firefox.configure(server, { engine: "local", serverUrl: UNREACHABLE });
  await firefox.goto(server.page("/local.html", `<h1>The weather is nice today.</h1>`));
  await firefox.command({ type: "translate-page" });
  await expect.poll(() => firefox.text("h1"), { timeout: 120_000 }).toMatch(JAPANESE);
});

test("falls back to the in-browser model when the server is unreachable in auto mode", async ({ firefox, server }) => {
  await firefox.configure(server, { engine: "auto", serverUrl: UNREACHABLE });
  await firefox.goto(server.page("/fallback.html", `<h1>The weather is nice today.</h1>`));
  await firefox.command({ type: "translate-page" });
  await expect.poll(() => firefox.text("h1"), { timeout: 120_000 }).toMatch(JAPANESE);
});

const LONG = Array(30).fill("The extension observes DOM mutations and sends visible text to the translation engine.").join(" ");

const leaving: [string, (firefox: Firefox) => Promise<void>][] = [
  ["the tab is closed", (firefox) => firefox.reopenPage()],
  ["the tab navigates away", async () => {}],
];
for (const [how, leave] of leaving) {
  test(`frees the engine when ${how} in the middle of a generation`, async ({ firefox, server }) => {
    await firefox.configure(server, { engine: "local", serverUrl: UNREACHABLE });
    await firefox.goto(server.page("/long.html", `<p>${LONG}</p>`));
    await firefox.command({ type: "translate-page" });
    // The engine loads in a few seconds; the paragraph takes minutes to generate.
    await new Promise((r) => setTimeout(r, 8_000));
    expect(await firefox.text("p")).toBe(LONG);
    await leave(firefox);

    await firefox.goto(server.page("/after.html", `<h1>The weather is nice today.</h1>`));
    await firefox.command({ type: "translate-page" });
    // Had the left page's generation kept going, this would wait out its minutes.
    await expect.poll(() => firefox.text("h1"), { timeout: 20_000 }).toMatch(JAPANESE);
  });
}
