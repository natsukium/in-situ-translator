import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

const OUTPUT = path.resolve(import.meta.dirname, "../.output");
export const ADDON_ID = "in-situ-translator@natsukium";
/** Fixed so that tests can open moz-extension:// pages. */
export const ADDON_UUID = "6a1d1d7e-0b6f-4c55-9d43-0d5b8d1f2a10";

/** The build `pnpm test:e2e:firefox` and `pnpm test:e2e:android` make: `wxt zip -b firefox --mode e2e`. */
export function addonZip(): string {
  // Stale zips from earlier builds linger in .output; the newest one is the build just made.
  const zips = fs.existsSync(OUTPUT)
    ? fs
        .readdirSync(OUTPUT)
        .filter((f) => f.endsWith("-firefox-e2e.zip"))
        .sort((a, b) => fs.statSync(path.join(OUTPUT, b)).mtimeMs - fs.statSync(path.join(OUTPUT, a)).mtimeMs)
    : [];
  const zip = zips[0];
  if (!zip) throw new Error("no Firefox e2e build in .output; run pnpm test:e2e:firefox");
  return path.join(OUTPUT, zip);
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
    probe.on("error", reject);
  });
}

/**
 * A geckodriver session with the extension installed as a temporary add-on, under the fixed
 * UUID. `firefoxOptions` say which Firefox to drive: a binary on the host or an Android package.
 */
export class Gecko {
  private constructor(
    private readonly driver: ChildProcess,
    private readonly base: string,
  ) {}

  static async start(firefoxOptions: { prefs?: Record<string, unknown> } & Record<string, unknown>): Promise<Gecko> {
    const port = await freePort();
    // System access lets the session run scripts in browser chrome, since WebDriver refuses
    // to navigate content to a moz-extension: URL.
    const driver = spawn(process.env.GECKODRIVER!, ["--port", String(port), "--allow-system-access"], { stdio: "ignore" });
    const root = `http://127.0.0.1:${port}`;
    for (let attempt = 0; ; attempt++) {
      try {
        if ((await fetch(`${root}/status`)).ok) break;
      } catch (e) {
        if (attempt > 100) throw e;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    const prefs = { ...firefoxOptions.prefs, "extensions.webextensions.uuids": JSON.stringify({ [ADDON_ID]: ADDON_UUID }) };
    const session = await send<{ sessionId: string }>(root, "POST", "/session", {
      capabilities: { alwaysMatch: { browserName: "firefox", "moz:firefoxOptions": { ...firefoxOptions, prefs } } },
    });
    const gecko = new Gecko(driver, `${root}/session/${session.sessionId}`);
    await gecko.call("POST", "/timeouts", { script: 10 * 60_000 });
    await gecko.call("POST", "/moz/addon/install", { addon: fs.readFileSync(addonZip()).toString("base64"), temporary: true });
    return gecko;
  }

  async close(): Promise<void> {
    await this.call("DELETE", "").catch(() => {});
    this.driver.kill();
  }

  call<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    return send<T>(this.base, method, path, body);
  }

  /** Runs `script` with system privileges in browser chrome, then returns to content. */
  async chrome(script: string, ...args: unknown[]): Promise<void> {
    await this.call("POST", "/moz/context", { context: "chrome" });
    await this.call("POST", "/execute/sync", { script, args });
    await this.call("POST", "/moz/context", { context: "content" });
  }

  /** Runs `fn(...args)` in the current page and returns what it resolves to, or throws what it rejects with. */
  async run<A extends unknown[], T>(fn: (...args: A) => Promise<T>, ...args: A): Promise<T> {
    const script = `const done = arguments[arguments.length - 1];
      (${fn.toString()})(...Array.from(arguments).slice(0, -1)).then(
        (value) => done({ ok: true, value }),
        (e) => done({ ok: false, error: String(e) }),
      );`;
    const res = await this.call<{ ok: true; value: T } | { ok: false; error: string }>("POST", "/execute/async", { script, args });
    if (!res.ok) throw new Error(res.error);
    return res.value;
  }

  async goto(url: string): Promise<void> {
    await this.call("POST", "/url", { url });
  }

  async element(selector: string): Promise<string> {
    return elementId(await this.call("POST", "/element", { using: "css selector", value: selector }));
  }

  async text(selector: string): Promise<string> {
    return this.call<string>("GET", `/element/${await this.element(selector)}/text`);
  }
}

/** WebDriver names an element reference by a fixed, vendor-neutral key; its value is the id. */
export function elementId(reference: Record<string, string>): string {
  return Object.values(reference)[0]!;
}

async function send<T>(base: string, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json()) as { value: T & { error?: string; message?: string } };
  if (json.value?.error) throw new Error(`${method} ${path}: ${json.value.error}: ${json.value.message}`);
  return json.value;
}
