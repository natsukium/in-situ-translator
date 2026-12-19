import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { localModel, NO_MODEL } from "../model";
import { expect, test, type Firefox } from "./fixtures";

const MODEL = localModel();
const JAPANESE = /[぀-ヿ一-鿿]/;
const UNREACHABLE = "http://127.0.0.1:9";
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

const SENTENCES = [
  "The weather is nice today.",
  "She reads a book every evening.",
  "The train arrives at eight o'clock.",
  "We should buy some bread and milk.",
  "The mountains are covered in snow.",
  "He plays the piano after work.",
  "The river flows through the valley.",
  "They visited the museum last weekend.",
  "The cat sleeps on the warm floor.",
  "Please open the window, it is too hot.",
  "The library closes at nine in the evening.",
  "Birds sing in the trees in the morning.",
];

async function allTranslated(firefox: Firefox): Promise<boolean> {
  for (let i = 0; i < SENTENCES.length; i++) {
    const text = await firefox.text(`p:nth-of-type(${i + 1})`).catch(() => "");
    if (text === SENTENCES[i] || !JAPANESE.test(text)) return false;
  }
  return true;
}

for (const n of [1, 2, 4]) {
  test(`translates ${SENTENCES.length} segments with localConcurrency ${n}`, async ({ firefox, server }) => {
    await firefox.configure(server, { engine: "local", serverUrl: UNREACHABLE, localConcurrency: n });
    await firefox.goto(server.page("/parallel.html", SENTENCES.map((s) => `<p>${s}</p>`).join("\n")));
    const start = Date.now();
    await firefox.command({ type: "translate-page" });
    await expect.poll(() => allTranslated(firefox), { timeout: 300_000, intervals: [250] }).toBe(true);
    console.log(`localConcurrency=${n} translated ${SENTENCES.length} segments in ${Date.now() - start} ms`);
  });
}

test("reloads the engine when localConcurrency changes while it is loaded", async ({ firefox, server }) => {
  await firefox.configure(server, { engine: "local", serverUrl: UNREACHABLE, localConcurrency: 1 });
  await firefox.goto(server.page("/first.html", `<h1>The weather is nice today.</h1>`));
  await firefox.command({ type: "translate-page" });
  await expect.poll(() => firefox.text("h1"), { timeout: 120_000 }).toMatch(JAPANESE);
  await firefox.configure(server, { engine: "local", serverUrl: UNREACHABLE, localConcurrency: 2 });
  await firefox.goto(server.page("/second.html", `<h1>She reads a book every evening.</h1>`));
  await firefox.command({ type: "translate-page" });
  await expect.poll(() => firefox.text("h1"), { timeout: 120_000 }).toMatch(JAPANESE);
});

test("measures throughput for each slot count on the real model", async ({ firefox, server }) => {
  await firefox.configure(server, { engine: "local", serverUrl: UNREACHABLE, localConcurrency: 1 });
  // The request only starts the measurement; its end arrives as a broadcast.
  const results = await firefox.extension(
    () =>
      new Promise<{ nParallel: number; tokensPerSecond?: number; error?: string }[]>((resolve, reject) => {
        browser.runtime.onMessage.addListener((msg: { type: string; progress?: { done: boolean; results: never[]; error?: string } }) => {
          if (msg.type !== "local-benchmark-progress" || !msg.progress!.done) return;
          if (msg.progress!.error) reject(new Error(msg.progress!.error));
          else resolve(msg.progress!.results);
        });
        void browser.runtime.sendMessage({ type: "local-benchmark" });
      }),
  );
  console.log(results.map((r) => `n=${r.nParallel}: ${r.tokensPerSecond?.toFixed(1) ?? r.error} tok/s`).join(", "));
  expect(results.map((r) => r.nParallel)).toEqual([1, 2, 4, 8]);
  for (const r of results) expect(r.tokensPerSecond).toBeGreaterThan(0);
});
