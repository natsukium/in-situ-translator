import { browser } from "wxt/browser";
import { storage } from "wxt/utils/storage";
import { Limiter } from "./limiter";
import { unwrap, type BackgroundRequest, type Reply } from "./messages";
import type { ProfileSetting } from "./profiles";

export type EngineMode = "auto" | "server" | "local";
export type SiteRule = "always" | "never";

export interface Settings {
  serverUrl: string;
  /** Model id on the server; empty means the first model the server lists. */
  model: string;
  /** How to prompt the server's model; `auto` picks from the model id. */
  profile: ProfileSetting;
  concurrency: number;
  /** Simultaneous generations for the in-browser model; 1 is the safe default. */
  localConcurrency: number;
  sourceLang: string;
  targetLang: string;
  engine: EngineMode;
  /** Hosts translated on load. */
  alwaysTranslate: string[];
  /** Hosts never translated on load, even in a language in alwaysTranslateLanguages. */
  neverTranslate: string[];
  /** Codes from LANGUAGES whose pages are translated on load. */
  alwaysTranslateLanguages: string[];
}

export const DEFAULT_SETTINGS: Settings = {
  serverUrl: "http://localhost:8000",
  model: "",
  profile: "auto",
  concurrency: 16,
  localConcurrency: 1,
  sourceLang: "en",
  targetLang: "ja",
  engine: "auto",
  alwaysTranslate: [],
  neverTranslate: [],
  alwaysTranslateLanguages: [],
};

export const settingsItem = storage.defineItem<Settings>("sync:settings", {
  fallback: DEFAULT_SETTINGS,
});

export async function getSettings(): Promise<Settings> {
  return { ...DEFAULT_SETTINGS, ...(await settingsItem.getValue()) };
}

const writes = new Limiter(1);

/** The settings with `hostname` under `rule` and under no other. */
export function withSiteRule(s: Settings, hostname: string, rule: SiteRule | undefined): Partial<Settings> {
  const alwaysTranslate = s.alwaysTranslate.filter((h) => h !== hostname);
  const neverTranslate = s.neverTranslate.filter((h) => h !== hostname);
  if (rule === "always") alwaysTranslate.push(hostname);
  if (rule === "never") neverTranslate.push(hostname);
  return { alwaysTranslate, neverTranslate };
}

export function withLanguageRule(s: Settings, lang: string, on: boolean): Partial<Settings> {
  const others = s.alwaysTranslateLanguages.filter((l) => l !== lang);
  return { alwaysTranslateLanguages: on ? [...others, lang] : others };
}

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

/** Sets whether `hostname` is always translated on load, never, or as its language decides. */
export async function setSiteRule(hostname: string, rule: SiteRule | undefined): Promise<Settings> {
  return send({ type: "site-rule", hostname, rule });
}

/** Adds `lang` to, or removes it from, the languages translated on load. */
export async function setLanguageRule(lang: string, on: boolean): Promise<Settings> {
  return send({ type: "language-rule", lang, on });
}

async function send(req: BackgroundRequest): Promise<Settings> {
  return unwrap((await browser.runtime.sendMessage(req)) as Reply<Settings>);
}
