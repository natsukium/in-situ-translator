import { browser } from "wxt/browser";
import { storage } from "wxt/utils/storage";
import { Limiter } from "./limiter";
import { unwrap, type BackgroundRequest, type Reply } from "./messages";
import type { ProfileSetting } from "./profiles";

export type EngineMode = "auto" | "server" | "local";

export interface Settings {
  serverUrl: string;
  /** Model id on the server; empty means the first model the server lists. */
  model: string;
  /** How to prompt the server's model; `auto` picks from the model id. */
  profile: ProfileSetting;
  concurrency: number;
  sourceLang: string;
  targetLang: string;
  engine: EngineMode;
  alwaysTranslate: string[];
}

export const DEFAULT_SETTINGS: Settings = {
  serverUrl: "http://localhost:8000",
  model: "",
  profile: "auto",
  concurrency: 16,
  sourceLang: "en",
  targetLang: "ja",
  engine: "auto",
  alwaysTranslate: [],
};

export const settingsItem = storage.defineItem<Settings>("sync:settings", {
  fallback: DEFAULT_SETTINGS,
});

export async function getSettings(): Promise<Settings> {
  return { ...DEFAULT_SETTINGS, ...(await settingsItem.getValue()) };
}

const writes = new Limiter(1);

/**
 * Applies `change` to the stored settings. Only the background calls it, so every write
 * starts from the one before it; pages ask the background through updateSettings.
 */
export function changeSettings(change: (current: Settings) => Partial<Settings>): Promise<Settings> {
  return writes.run(async () => {
    const current = await getSettings();
    const next = { ...current, ...change(current) };
    await settingsItem.setValue(next);
    return next;
  });
}

export function watchSettings(callback: (settings: Settings) => void): void {
  settingsItem.watch((s) => callback({ ...DEFAULT_SETTINGS, ...s }));
}

/**
 * Has the background apply `patch`. Each write replaces the whole object, so writes from two
 * pages, or two writes from one, would drop each other's change; and a popup that closes
 * before its own read and write finish would lose it, while a message is sent at once.
 */
export async function updateSettings(patch: Partial<Settings>): Promise<Settings> {
  return send({ type: "settings-update", patch });
}

/** Adds `hostname` to, or removes it from, the sites translated on load. */
export async function setAlwaysTranslate(hostname: string, on: boolean): Promise<Settings> {
  return send({ type: "always-translate", hostname, on });
}

async function send(req: BackgroundRequest): Promise<Settings> {
  return unwrap((await browser.runtime.sendMessage(req)) as Reply<Settings>);
}
