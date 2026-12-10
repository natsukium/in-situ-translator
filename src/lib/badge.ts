import type { ContentState } from "./messages";

export interface Badge {
  text: string;
  color: string;
  /** What the status adds to the extension's name in the tooltip, as a message key and substitutions. */
  detail?: ["translatingParagraphs", string] | ["pageTranslated"] | ["someParagraphsFailed", string];
}

const BLUE = "#0969da";
const RED = "#cf222e";
const GREEN = "#1a7f37";
const MAX_COUNT = 99;

/** Work in progress outranks a failure, which the retry button cannot address until the rest settles. */
export function badgeFor({ active, pending, lastError }: Pick<ContentState, "active" | "pending" | "lastError">): Badge {
  if (pending > 0) {
    const text = pending > MAX_COUNT ? `${MAX_COUNT}+` : String(pending);
    return { text, color: BLUE, detail: ["translatingParagraphs", String(pending)] };
  }
  if (lastError !== undefined) return { text: "!", color: RED, detail: ["someParagraphsFailed", lastError] };
  if (active) return { text: "✓", color: GREEN, detail: ["pageTranslated"] };
  return { text: "", color: BLUE };
}

/**
 * Returns a function that sends the current state once the running task ends, and only if it
 * differs from what was sent last, since one change often comes as a run of notifications.
 * `force` sends it even when unchanged, for a badge the browser has cleared.
 */
export function stateReporter(read: () => ContentState, send: (state: ContentState) => void): (force?: boolean) => void {
  let sent = JSON.stringify(read());
  let queued = false;
  let forced = false;
  return (force = false) => {
    forced ||= force;
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      const current = read();
      const key = JSON.stringify(current);
      const due = forced || key !== sent;
      queued = false;
      forced = false;
      if (!due) return;
      sent = key;
      send(current);
    });
  };
}
