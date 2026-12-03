import type { AppliedSegment, Ownership } from "./dom";

const HOVER_HIGHLIGHT = "insitu-hover";
const SHOW_DELAY_MS = 350;

const STYLE = `
:host { all: initial; }
.tip {
  position: fixed;
  z-index: 2147483647;
  max-width: min(480px, calc(100vw - 16px));
  padding: 8px 10px;
  border-radius: 6px;
  background: #1f2328;
  color: #f0f3f6;
  font: 13px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif;
  box-shadow: 0 4px 16px rgb(0 0 0 / 0.25);
  pointer-events: none;
  white-space: normal;
  overflow-wrap: anywhere;
}
.tip[hidden] { display: none; }
`;

/** Shows the original text of a translated segment on hover, or on tap for touch input. */
export class OriginalTooltip {
  private tip: HTMLDivElement;
  private current: AppliedSegment | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private highlight = "highlights" in CSS ? new Highlight() : undefined;

  constructor(
    private readonly doc: Document,
    private readonly ownership: Ownership,
  ) {
    const host = doc.createElement("insitu-tooltip");
    const shadow = host.attachShadow({ mode: "closed" });
    const style = doc.createElement("style");
    style.textContent = STYLE;
    this.tip = doc.createElement("div");
    this.tip.className = "tip";
    this.tip.hidden = true;
    shadow.append(style, this.tip);
    doc.documentElement.append(host);
    if (this.highlight) CSS.highlights.set(HOVER_HIGHLIGHT, this.highlight);

    doc.addEventListener("pointermove", this.onPointerMove, { passive: true });
    doc.addEventListener("pointerdown", this.onPointerDown, { passive: true });
    doc.addEventListener("scroll", this.hide, { passive: true, capture: true });
  }

  private onPointerMove = (e: PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    const applied = this.segmentAt(e.clientX, e.clientY);
    if (applied === this.current) return;
    this.hide();
    if (!applied) return;
    this.current = applied;
    this.timer = setTimeout(() => this.show(applied), SHOW_DELAY_MS);
  };

  private onPointerDown = (e: PointerEvent) => {
    if (e.pointerType === "mouse") return;
    const applied = this.segmentAt(e.clientX, e.clientY);
    const wasShown = applied !== undefined && applied === this.current;
    this.hide();
    if (applied && !wasShown) {
      this.current = applied;
      this.show(applied);
    }
  };

  hide = () => {
    clearTimeout(this.timer);
    this.current = undefined;
    this.tip.hidden = true;
    this.highlight?.clear();
  };

  private segmentAt(x: number, y: number): AppliedSegment | undefined {
    const node = caretNodeFromPoint(this.doc, x, y);
    const applied = this.ownership.lookup(node);
    if (!applied) return undefined;
    // caret lookups snap to the nearest text even when the pointer is over blank space.
    const rects = rangeOf(this.doc, applied).getClientRects();
    for (const r of rects) {
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return applied;
    }
    return undefined;
  }

  private show(applied: AppliedSegment): void {
    const range = rangeOf(this.doc, applied);
    this.highlight?.add(range);
    this.tip.textContent = applied.segment.text;
    this.tip.hidden = false;

    const rects = Array.from(range.getClientRects());
    const anchor = rects[rects.length - 1] ?? range.getBoundingClientRect();
    const tipRect = this.tip.getBoundingClientRect();
    const margin = 6;
    const viewportW = this.doc.documentElement.clientWidth;
    const viewportH = this.doc.documentElement.clientHeight;
    let top = anchor.bottom + margin;
    if (top + tipRect.height > viewportH) top = Math.max(margin, (rects[0] ?? anchor).top - tipRect.height - margin);
    const left = Math.min(Math.max(margin, anchor.left), viewportW - tipRect.width - margin);
    this.tip.style.top = `${top}px`;
    this.tip.style.left = `${Math.max(margin, left)}px`;
  }
}

function rangeOf(doc: Document, applied: AppliedSegment): Range {
  const range = doc.createRange();
  range.setStartBefore(applied.translated[0]!);
  range.setEndAfter(applied.translated[applied.translated.length - 1]!);
  return range;
}

function caretNodeFromPoint(doc: Document, x: number, y: number): Node | null {
  if ("caretPositionFromPoint" in doc) return doc.caretPositionFromPoint(x, y)?.offsetNode ?? null;
  return (doc as Document).caretRangeFromPoint(x, y)?.startContainer ?? null;
}
