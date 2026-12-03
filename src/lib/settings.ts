import { storage } from "wxt/utils/storage";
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

export async function updateSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await getSettings()), ...patch };
  await settingsItem.setValue(next);
  return next;
}
