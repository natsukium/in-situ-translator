import type { TranslateRequest } from "./engines/types";
import type { BenchmarkProgress, BenchmarkResult, DownloadProgress, LocalStatus } from "./local/runtime";
import type { PlaceholderShape } from "./segment";
import type { Settings, SiteRule } from "./settings";
import type { EngineKind } from "./translator";

export const TRANSLATE_PORT = "translate";

export type Languages = Pick<TranslateRequest, "sourceLang" | "targetLang">;

export type PortRequest =
  /** Carries the page's languages, so a request never goes out in one the page has left. */
  | ({ type: "translate"; id: number; text: string; shape: PlaceholderShape; context: string } & Languages)
  /** Drops the request if it is still queued; one that already started runs to completion. */
  | { type: "cancel"; id: number };
export type PortResponse =
  | { type: "result"; id: number; translation: string; engine: EngineKind }
  | { type: "error"; id: number; message: string }
  | { type: "cancelled"; id: number };

/** Commands sent to the content script of a tab. */
export type ContentCommand =
  | { type: "translate-page" }
  | { type: "restore" }
  | { type: "translate-selection" }
  | { type: "pick-element" }
  | { type: "retry" }
  | { type: "get-state" };

export interface ContentState {
  active: boolean;
  /** The page's language as a code from LANGUAGES, once detected; undefined for one not offered. */
  pageLang?: string;
  /** Paragraphs sent for translation and not answered yet. */
  pending: number;
  /** The engines whose translations are on the page, in a fixed order. */
  engines: EngineKind[];
  /** Why the last paragraph that could not be translated failed, until a retry. */
  lastError?: string;
}

/** Requests handled by the background script. */
export type BackgroundRequest =
  | { type: "local-status" }
  | { type: "local-download" }
  /** Starts measuring in-browser throughput with each slot count; translations wait meanwhile. */
  | { type: "local-benchmark" }
  | { type: "cache-clear" }
  | { type: "settings-update"; patch: Partial<Settings> }
  | { type: "site-rule"; hostname: string; rule: SiteRule | undefined }
  | { type: "language-rule"; lang: string; on: boolean }
  /** Sent by a tab's top frame whenever its state changes, for the toolbar badge. */
  | { type: "page-state"; state: ContentState };

/** Requests handled by the offscreen document that hosts the local model in Chrome. */
export type OffscreenRequest = { target: "offscreen" } & (
  | { type: "local-translate"; id: number; req: TranslateRequest }
  | { type: "local-abort"; id: number }
  | { type: "local-status" }
  | { type: "local-download" }
  | { type: "local-configure"; nParallel: number }
  | { type: "local-benchmark"; counts: number[] }
);

export type Broadcast =
  | { type: "local-progress"; progress: DownloadProgress }
  | { type: "local-benchmark-progress"; progress: BenchmarkProgress };

export type { BenchmarkResult, EngineKind, LocalStatus };

/** How the background and the offscreen document answer a request: errors cross as messages. */
export type Reply<T> = { ok: true; value: T } | { ok: false; error: string };

/** Answers through `sendResponse` once `work` settles; the listener must then return true. */
export function respond(work: Promise<unknown>, sendResponse: (reply: Reply<unknown>) => void): void {
  work.then(
    (value) => sendResponse({ ok: true, value }),
    (e) => sendResponse({ ok: false, error: e instanceof Error ? e.message : String(e) }),
  );
}

export function unwrap<T>(reply: Reply<T>): T {
  if (!reply.ok) throw new Error(reply.error);
  return reply.value;
}
