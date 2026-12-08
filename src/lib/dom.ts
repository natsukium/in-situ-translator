import {
  buildNodes,
  isLeafElement,
  parseTranslation,
  serializeRun,
  type Segment,
} from "./segment";

export interface AppliedSegment {
  segment: Segment;
  translated: Node[];
  /** Original children of each placeholder element, which buildNodes overwrites. */
  originalChildren: Map<Element, Node[]>;
  /** What buildNodes left in each placeholder element, to tell whether the page changed it since. */
  translatedChildren: Map<Element, Node[]>;
}

/**
 * Tracks every node that belongs to a pending or translated segment, so rescans
 * after DOM mutations skip them and hover lookups find their segment.
 */
export class Ownership {
  private owners = new WeakMap<Node, Segment>();
  private applied = new Map<Segment, AppliedSegment>();

  claim(segment: Segment): void {
    for (const node of segment.nodes) this.owners.set(node, segment);
  }

  release(segment: Segment): void {
    for (const node of segment.nodes) this.owners.delete(node);
  }

  isOwned = (node: Node): boolean => this.owners.has(node);

  get size(): number {
    return this.applied.size;
  }

  /** Whether `node` lies inside a pending or translated segment. */
  isInsideOwned(node: Node | null): boolean {
    for (let n = node; n; n = n.parentNode) if (this.owners.has(n)) return true;
    return false;
  }

  /** Finds the translated segment that `node` or one of its ancestors belongs to. */
  lookup(node: Node | null): AppliedSegment | undefined {
    for (let n = node; n; n = n.parentNode) {
      const segment = this.owners.get(n);
      if (segment) return this.applied.get(segment);
    }
    return undefined;
  }

  /**
   * `changed`: the page altered the segment, which is released. `invalid`: the output's
   * placeholders do not fit the segment, which is left as it was and stays claimed.
   */
  apply(segment: Segment, output: string): "applied" | "changed" | "invalid" {
    if (!isIntact(segment)) {
      this.release(segment);
      return "changed";
    }
    const tokens = parseTranslation(output, segment.elements.length, (i) =>
      isLeafElement(segment.elements[i]!),
    );
    if (!tokens) return "invalid";
    const doc = segment.parent.ownerDocument;
    const originalChildren = new Map<Element, Node[]>();
    for (const el of segment.elements) originalChildren.set(el, Array.from(el.childNodes));

    // Both directions detach the old run before touching the inline elements: a valid
    // translation may nest them differently from the source, and an element already
    // moved under a sibling must not be removed from there as part of the run.
    const marker = detachRun(segment.parent, segment.nodes);
    const translated = buildNodes(tokens, segment, doc);
    // Restore and hover locate the segment through its translated nodes, so keep one.
    if (translated.length === 0) translated.push(doc.createTextNode(""));
    insertAt(marker, translated);

    const translatedChildren = new Map<Element, Node[]>();
    for (const el of segment.elements) translatedChildren.set(el, Array.from(el.childNodes));
    for (const node of translated) this.owners.set(node, segment);
    this.applied.set(segment, { segment, translated, originalChildren, translatedChildren });
    return "applied";
  }

  restore(applied: AppliedSegment): void {
    const { segment, translated, originalChildren, translatedChildren } = applied;
    // The original goes back where the translated nodes that are still in place are.
    // Elements the page took out of the run stay out; everything else, including the
    // original text around them, comes back.
    const surviving = translated.filter((n) => n.parentNode === segment.parent);
    const removed = new Set(translated.filter((n) => n.parentNode !== segment.parent));
    const marker = surviving.length ? detachRun(segment.parent, surviving) : undefined;
    // An element the page re-rendered since holds the page's content, not ours. Decide
    // for all of them first: restoring one moves nested elements out of another. Empty
    // them all before refilling, since a translation that inverted a nesting would
    // otherwise have an element appended inside its own descendant.
    const untouched = [...originalChildren].filter(([el]) =>
      sameNodes(el.childNodes, translatedChildren.get(el)!),
    );
    for (const [el] of untouched) el.replaceChildren();
    for (const [el, children] of untouched) el.replaceChildren(...children.filter((n) => !removed.has(n)));
    if (marker) insertAt(marker, segment.nodes.filter((n) => !removed.has(n)));
    for (const node of translated) this.owners.delete(node);
    this.release(segment);
    this.applied.delete(segment);
  }

  /** The translation applied to `segment`, while it is still on the page. */
  appliedOf(segment: Segment): AppliedSegment | undefined {
    return this.applied.get(segment);
  }

  /** Every translation still applied. */
  appliedSegments(): AppliedSegment[] {
    return [...this.applied.values()];
  }

  /** Lets go of translated segments the page has removed, which nothing can restore into. */
  forgetDetached(): Segment[] {
    const forgotten: Segment[] = [];
    for (const applied of [...this.applied.values()]) {
      if (applied.translated.some((n) => n.isConnected)) continue;
      for (const node of applied.translated) this.owners.delete(node);
      this.release(applied.segment);
      this.applied.delete(applied.segment);
      forgotten.push(applied.segment);
    }
    return forgotten;
  }

  restoreAll(): void {
    for (const applied of [...this.applied.values()]) this.restore(applied);
  }
}

/** A segment is safe to replace only if the page has not moved or edited its nodes meanwhile. */
export function isIntact(segment: Segment): boolean {
  if (!segment.parent.isConnected) return false;
  if (!segment.nodes.every((n) => n.parentNode === segment.parent)) return false;
  // Anything the page inserted inside the run would be moved past it on restore.
  // Comments are not part of a segment but may already sit between its nodes.
  let i = 0;
  for (let n: Node | null = segment.nodes[0]!; n && i < segment.nodes.length; n = n.nextSibling) {
    if (n === segment.nodes[i]) i++;
    else if (n.nodeType !== Node.COMMENT_NODE) return false;
  }
  if (i !== segment.nodes.length) return false;
  // The inline structure matters too: buildNodes reuses the captured elements, so one
  // the page swapped out meanwhile would come back and replace the page's version.
  const elements: Element[] = [];
  if (serializeRun(segment.nodes, elements) !== segment.source) return false;
  return elements.length === segment.elements.length && elements.every((el, i) => el === segment.elements[i]);
}

/** Removes `nodes` (all children of `parent`) and returns a marker where they were. */
function detachRun(parent: Node, nodes: Node[]): Comment {
  const marker = parent.ownerDocument!.createComment("");
  parent.insertBefore(marker, nodes[0]!);
  for (const node of nodes) parent.removeChild(node);
  return marker;
}

function insertAt(marker: Comment, nodes: Node[]): void {
  for (const node of nodes) marker.parentNode!.insertBefore(node, marker);
  marker.remove();
}

function sameNodes(current: NodeListOf<ChildNode>, expected: Node[]): boolean {
  return current.length === expected.length && expected.every((n, i) => current[i] === n);
}
