import { blockAncestor, containerElement } from "./segment";

let picking: Promise<Element | null> | undefined;

/**
 * Lets the user click (or tap) an element; resolves with its block container, or null on Escape.
 * A pick already in progress is shared rather than stacked under a second outline.
 */
export function pickElement(doc: Document): Promise<Element | null> {
  return (picking ??= startPick(doc).finally(() => {
    picking = undefined;
  }));
}

function startPick(doc: Document): Promise<Element | null> {
  return new Promise((resolve) => {
    const outline = doc.createElement("insitu-picker");
    Object.assign(outline.style, {
      position: "fixed",
      zIndex: "2147483646",
      pointerEvents: "none",
      border: "2px solid #0969da",
      background: "rgb(9 105 218 / 0.08)",
      borderRadius: "3px",
      display: "none",
    });
    doc.documentElement.append(outline);

    const targetAt = (x: number, y: number) => {
      const el = doc.elementFromPoint(x, y);
      const container = el && blockAncestor(el);
      return container ? containerElement(container) : null;
    };
    const onMove = (e: PointerEvent) => {
      const el = targetAt(e.clientX, e.clientY);
      if (!el) return;
      const r = el.getBoundingClientRect();
      Object.assign(outline.style, {
        display: "block",
        top: `${r.top}px`,
        left: `${r.left}px`,
        width: `${r.width}px`,
        height: `${r.height}px`,
      });
    };
    const onClick = (e: MouseEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      finish(targetAt(e.clientX, e.clientY));
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") finish(null);
    };
    const finish = (el: Element | null) => {
      doc.removeEventListener("pointermove", onMove, true);
      doc.removeEventListener("click", onClick, true);
      doc.removeEventListener("keydown", onKey, true);
      outline.remove();
      resolve(el);
    };
    doc.addEventListener("pointermove", onMove, true);
    doc.addEventListener("click", onClick, true);
    doc.addEventListener("keydown", onKey, true);
  });
}
