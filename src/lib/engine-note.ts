import type { EngineKind } from "./translator";

export type EngineNote = ["translatedByServer", string] | ["translatedByLocal"] | ["translatedByFallback"];

/** What the popup says about who translated the page; the fallback matters most, as it is the surprise. */
export function engineNote(engines: EngineKind[], serverUrl: string): EngineNote | undefined {
  if (engines.includes("fallback")) return ["translatedByFallback"];
  if (engines.includes("local")) return ["translatedByLocal"];
  if (!engines.includes("server")) return undefined;
  let host = serverUrl;
  try {
    host = new URL(serverUrl).host;
  } catch {}
  return ["translatedByServer", host];
}
