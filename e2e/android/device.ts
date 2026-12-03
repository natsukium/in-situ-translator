import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export async function adb(...args: string[]): Promise<string> {
  return (await run("adb", args, { encoding: "utf8" })).stdout.trim();
}

/** The serial of the one device attached, or why there is none to test on. */
export function device(): { serial: string } | { skip: string } {
  if (!process.env.ANDROID_HOME || !process.env.FENIX_APK) return { skip: "run pnpm test:e2e:android in `nix develop .#android`" };
  let listing: string;
  try {
    listing = execFileSync("adb", ["devices"], { encoding: "utf8" });
  } catch {
    return { skip: "adb is not available" };
  }
  const serials = listing
    .split("\n")
    .slice(1)
    .filter((line) => line.endsWith("\tdevice"))
    .map((line) => line.split("\t")[0]!);
  const serial = process.env.ANDROID_SERIAL ?? serials[0];
  if (!serial || !serials.includes(serial)) return { skip: "no Android device or emulator attached; pnpm test:e2e:android boots one" };
  return { serial };
}

export interface Bounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** A view in uiautomator's dump. Web content shows up too, with an element's id as its resource id. */
export interface View {
  text: string;
  id: string;
  description: string;
  bounds: Bounds;
}

export type Match = (view: View) => boolean;

export const byId =
  (id: string): Match =>
  (v) =>
    v.id === id;
export const byDescription =
  (description: string | RegExp): Match =>
  (v) =>
    typeof description === "string" ? v.description === description : description.test(v.description);
export const byText =
  (text: string): Match =>
  (v) =>
    v.text === text;

/** The screen of one device, read through uiautomator and touched through `input`. */
export class Screen {
  constructor(private readonly serial: string) {}

  private adb(...args: string[]): Promise<string> {
    return adb("-s", this.serial, ...args);
  }

  async views(): Promise<View[]> {
    const out = await this.adb("exec-out", "uiautomator", "dump", "/dev/tty");
    return [...out.matchAll(/<node [^>]*>/g)].map(([node]) => {
      const attr = (name: string) => decode(new RegExp(` ${name}="([^"]*)"`).exec(node)?.[1] ?? "");
      const [left = 0, top = 0, right = 0, bottom = 0] = attr("bounds").match(/\d+/g)!.map(Number);
      return { text: attr("text"), id: attr("resource-id"), description: attr("content-desc"), bounds: { left, top, right, bottom } };
    });
  }

  /** Waits for a view to appear, and returns it with everything else on the screen then. */
  async waitForScreen(match: Match, what: string, timeout = 15_000): Promise<{ view: View; views: View[] }> {
    const deadline = Date.now() + timeout;
    for (;;) {
      const views = await this.views().catch(() => []);
      const view = views.find(match);
      if (view) return { view, views };
      if (Date.now() > deadline) throw new Error(`no ${what} on screen`);
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  async waitFor(match: Match, what: string, timeout?: number): Promise<View> {
    return (await this.waitForScreen(match, what, timeout)).view;
  }

  async tap(x: number, y: number): Promise<void> {
    await this.adb("shell", "input", "tap", String(Math.round(x)), String(Math.round(y)));
  }

  async tapView(view: View): Promise<void> {
    await this.tap((view.bounds.left + view.bounds.right) / 2, (view.bounds.top + view.bounds.bottom) / 2);
  }

  async back(): Promise<void> {
    await this.adb("shell", "input", "keyevent", "KEYCODE_BACK");
  }
}

function decode(s: string): string {
  return s.replace(/&(amp|lt|gt|quot|apos|#\d+);/g, (_, e: string) =>
    e === "amp" ? "&" : e === "lt" ? "<" : e === "gt" ? ">" : e === "quot" ? '"' : e === "apos" ? "'" : String.fromCharCode(Number(e.slice(1))),
  );
}
