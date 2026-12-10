import { browser } from "wxt/browser";
import { isIntact, Ownership, type AppliedSegment } from "./dom";
import { TRANSLATE_PORT, type EngineKind, type Languages, type PortRequest, type PortResponse } from "./messages";
import { blockAncestor, collectSegments, containerElement, isShadowRoot, PLACEHOLDER_MISFIT, shapeOf, type Container, type Segment } from "./segment";

const PENDING_HIGHLIGHT = "insitu-pending";
const RESCAN_DELAY_MS = 250;
const MAX_CONTEXT_LENGTH = 200;

export interface PortLike {
  postMessage(message: PortRequest): void;
  disconnect(): void;
  onMessage: { addListener(listener: (message: PortResponse) => void): void };
  onDisconnect: { addListener(listener: () => void): void };
}

export interface VisibilityEntry {
  target: Element;
  isIntersecting: boolean;
  boundingClientRect: { top: number; bottom: number };
}

export interface VisibilityObserver {
  observe(target: Element): void;
  unobserve(target: Element): void;
  disconnect(): void;
}

/** What the translator needs from the browser, injectable so tests can drive it step by step. */
export interface PageEnvironment {
  connect(): PortLike;
  observeVisibility(callback: (entries: VisibilityEntry[]) => void): VisibilityObserver;
  /** Runs `callback` later and returns a function that cancels it. */
  later(callback: () => void): () => void;
  viewportHeight(): number;
}

export const browserEnvironment = (win: Window): PageEnvironment => ({
  connect: () => browser.runtime.connect({ name: TRANSLATE_PORT }) as unknown as PortLike,
  observeVisibility: (callback) => new IntersectionObserver(callback, { rootMargin: "50% 0px" }),
  later: (callback) => {
    const timer = win.setTimeout(callback, RESCAN_DELAY_MS);
    return () => win.clearTimeout(timer);
  },
  viewportHeight: () => win.innerHeight,
});

interface Request {
  id: number;
  range: Range;
  /** Lazy requests came from scrolling and are withdrawn when their segment scrolls away. */
  lazy: boolean;
}

/** A claimed segment that is not translated yet: waiting to be seen, or requested. */
interface Tracked {
  segment: Segment;
  request?: Request;
}

/**
 * Translates the page in place: visible segments first, then whatever scrolls into view
 * or gets added. A request whose segment scrolls out of range before an engine picks it
 * up is withdrawn and sent again when the segment comes back, so the queue always serves
 * what the reader is looking at rather than what they scrolled past.
 *
 * Every claimed, untranslated segment has exactly one Tracked record. Lazy ones are also
 * indexed by the element the visibility observer watches, and an element is observed
 * exactly while it has lazy segments.
 */
export class PageTranslator {
  readonly ownership = new Ownership();
  private port: PortLike | undefined;
  private suspended = false;
  private nextId = 0;
  private requests = new Map<number, Tracked>();
  private byTarget = new Map<Element, Set<Tracked>>();
  private visibility: VisibilityObserver;
  private mutations: MutationObserver;
  /**
   * Watch the original text nodes each translation took off the page. Frameworks keep
   * references to the text nodes they rendered and update those in place, so a live value
   * (a counter, a timestamp) changes there while the page still shows the old translation.
   * One per applied translation, disconnected when the translation is let go.
   */
  private originalWatchers = new Map<Segment, MutationObserver>();
  private rescanRoots = new Set<Container>();
  private cancelRescan: (() => void) | undefined;
  /** The body and the open shadow roots under it: the only nodes the mutation observer watches. */
  private watched = new Set<Node>();
  private highlight = "highlights" in CSS ? new Highlight() : undefined;
  active = false;
  /**
   * Blocks of segments that failed, for a retry to send again. Held weakly: no observer
   * runs for a failed selection, so nothing would notice the page removing its block.
   */
  private failedBlocks = new Set<WeakRef<Container>>();
  /** Why the last segment failed, until a retry or a restore. */
  lastError: string | undefined;
  /** Which engine produced each translation on the page; weak, so letting go of a translation forgets it. */
  private engineOf = new WeakMap<Segment, EngineKind>();
  /** Called after anything that may change `hasTranslations`, `pending`, `engines` or `lastError`. */
  onChange: (() => void) | undefined;

  constructor(
    private readonly doc: Document,
    private languages: Languages,
    private readonly env: PageEnvironment = browserEnvironment(doc.defaultView!),
  ) {
    if (this.highlight) CSS.highlights.set(PENDING_HIGHLIGHT, this.highlight);
    this.visibility = env.observeVisibility((entries) => this.onVisible(entries));
    this.mutations = new (doc.defaultView!.MutationObserver)((records) => this.onMutations(records));
  }

  translatePage(): void {
    if (this.active) return;
    this.active = true;
    this.observeRoot(this.doc.body);
    this.scan(this.doc.body);
    this.onChange?.();
  }

  /** Translates the segments under `root` right away, optionally only those touching `range`. */
  translateNow(root: Container, range?: Range): void {
    const segments = collectSegments(root, this.ownership.isOwned).filter(
      (s) => !range || s.nodes.some((n) => range.intersectsNode(n)),
    );
    for (const segment of segments) {
      this.watchRemovals(segment);
      this.ownership.claim(segment);
      this.send({ segment }, false);
    }
    this.onChange?.();
  }

  /**
   * Watches for the page removing `segment`, so its translation is let go. Each shadow root
   * from the segment's own up to the document is watched: removing a host reports nothing
   * inside it, and removing a node inside it reports nothing outside.
   */
  private watchRemovals(segment: Segment): void {
    let top = segment.parent.getRootNode();
    for (; isShadowRoot(top); top = top.host.getRootNode()) this.observeRoot(top);
    this.observeRoot(this.doc.body);
  }

  translateSelection(): void {
    const selection = this.doc.getSelection();
    if (!selection || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    const root = blockAncestor(range.commonAncestorContainer);
    if (root) this.translateNow(root, range);
  }

  /**
   * Switches language. What is already translated, or on its way, is in the old language,
   * so it is restored and, if the whole page was being translated, translated again.
   */
  setLanguages({ sourceLang, targetLang }: Languages): boolean {
    if (sourceLang === this.languages.sourceLang && targetLang === this.languages.targetLang) return false;
    this.languages = { sourceLang, targetLang };
    if (!this.hasTranslations) return false;
    const wasActive = this.active;
    this.restore();
    if (wasActive) this.translatePage();
    return true;
  }

  /** Asks again for what failed: failed segments were released, so their blocks are collected anew. */
  retry(): void {
    const blocks = this.failedContainers();
    this.clearFailures();
    // Sent at once, wherever the block is: the reader asked for these, and one scrolled
    // away would otherwise wait for them to come back to it.
    for (const block of blocks) this.translateNow(block);
    this.onChange?.();
  }

  /** The failed blocks still on the page, each once. */
  private failedContainers(): Container[] {
    const blocks = new Set<Container>();
    for (const ref of this.failedBlocks) {
      const block = ref.deref();
      if (block?.isConnected) blocks.add(block);
    }
    return [...blocks];
  }

  private clearFailures(): void {
    this.failedBlocks.clear();
    this.lastError = undefined;
  }

  restore(): void {
    this.active = false;
    this.clearFailures();
    this.port?.disconnect();
    this.port = undefined;
    this.visibility.disconnect();
    this.mutations.disconnect();
    for (const observer of this.originalWatchers.values()) observer.disconnect();
    this.originalWatchers.clear();
    this.watched.clear();
    this.cancelRescan?.();
    this.cancelRescan = undefined;
    this.rescanRoots.clear();
    for (const t of this.tracked()) this.ownership.release(t.segment);
    this.requests.clear();
    this.byTarget.clear();
    this.highlight?.clear();
    this.ownership.restoreAll();
    this.onChange?.();
  }

  /**
   * Closes the port while the page sits in the back-forward cache. An open port keeps the
   * background working on this page's requests, which would hold the one-at-a-time local
   * engine against the page the reader went on to.
   */
  suspend(): void {
    this.suspended = true;
    this.port?.disconnect();
    this.port = undefined;
  }

  /** Sends again what was in flight when the page was suspended. */
  resume(): void {
    if (!this.suspended) return;
    this.suspended = false;
    this.requeue();
    this.onChange?.();
  }

  get hasTranslations(): boolean {
    return this.active || this.requests.size > 0 || this.ownership.size > 0;
  }

  get engines(): EngineKind[] {
    const used = new Set(this.ownership.appliedSegments().map((a) => this.engineOf.get(a.segment)));
    return (["server", "local", "fallback"] as const).filter((e) => used.has(e));
  }

  /** Requests sent and not yet answered; segments waiting to scroll into view are not counted. */
  get pending(): number {
    return this.requests.size;
  }

  /**
   * Counts for tests and diagnostics. `held` lists, by where, the page's nodes kept outside
   * the originals a translation replaced; each is meant to be on the page, as one the page
   * removed would keep its detached subtree alive.
   */
  stats(): {
    tracked: number;
    requested: Map<number, Segment>;
    observed: Element[];
    watched: Node[];
    failed: Container[];
    held: Record<string, Node[]>;
  } {
    const observed = [...this.byTarget.keys()];
    const watched = [...this.watched];
    return {
      tracked: this.tracked().size,
      requested: new Map([...this.requests].map(([id, t]) => [id, t.segment])),
      observed,
      watched,
      failed: this.failedContainers(),
      held: {
        tracked: [...this.tracked()].flatMap((t) => [t.segment.parent, ...t.segment.nodes]),
        observed,
        watched,
        rescanRoots: [...this.rescanRoots],
        highlighted: [...(this.highlight ?? [])].flatMap((r) => [(r as Range).startContainer, (r as Range).endContainer]),
        // A translation is let go once none of it is on the page.
        applied: this.ownership.appliedSegments().flatMap((a) => (a.translated.some((n) => n.isConnected) ? [] : a.translated)),
      },
    };
  }

  private tracked(): Set<Tracked> {
    const all = new Set(this.requests.values());
    for (const set of this.byTarget.values()) for (const t of set) all.add(t);
    return all;
  }

  private observeRoot(root: Node): void {
    if (this.watched.has(root)) return;
    this.watched.add(root);
    this.mutations.observe(root, { childList: true, subtree: true, characterData: true });
  }

  /**
   * A MutationObserver on the body does not see into shadow trees, so each open shadow
   * root under `root` is observed in its own right. Only roots are registered: every
   * registration lives until the observer disconnects.
   */
  private watchShadows(root: Node): void {
    const walker = this.doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    for (let n: Node | null = walker.currentNode; n; n = walker.nextNode()) {
      const shadow = (n as Element).shadowRoot;
      if (!shadow) continue;
      this.observeRoot(shadow);
      this.watchShadows(shadow);
    }
  }

  /** Drops registrations for shadow roots the page removed, which would keep them alive. */
  private pruneWatched(): void {
    if ([...this.watched].every((n) => n.isConnected)) return;
    const pending = this.mutations.takeRecords();
    this.mutations.disconnect();
    const roots = [...this.watched].filter((n) => n.isConnected);
    this.watched.clear();
    roots.forEach((r) => this.observeRoot(r));
    if (pending.length) this.onMutations(pending);
  }

  private scan(root: Container): void {
    if (this.active) this.watchShadows(root);
    for (const segment of collectSegments(root, this.ownership.isOwned)) {
      this.ownership.claim(segment);
      this.wait({ segment });
    }
  }

  private wait(t: Tracked): void {
    const target = containerElement(t.segment.parent);
    let set = this.byTarget.get(target);
    if (!set) this.byTarget.set(target, (set = new Set()));
    set.add(t);
    // Re-observing makes the observer report the current state even if the element
    // is already observed, which a plain observe() would not.
    this.visibility.unobserve(target);
    this.visibility.observe(target);
  }

  /** Stops tracking `t` without touching its claim on the page. */
  private untrack(t: Tracked): void {
    if (t.request) {
      this.requests.delete(t.request.id);
      this.highlight?.delete(t.request.range);
      t.request = undefined;
    }
    const target = containerElement(t.segment.parent);
    const set = this.byTarget.get(target);
    if (set?.delete(t) && set.size === 0) {
      this.byTarget.delete(target);
      this.visibility.unobserve(target);
    }
  }

  /**
   * Gives up a segment the page changed while it was tracked. Mutations inside owned
   * nodes are ignored, so rescanning here is the only way the new text gets translated.
   */
  private drop(t: Tracked): void {
    this.untrack(t);
    this.ownership.release(t.segment);
    if (this.active && t.segment.parent.isConnected) this.rescan(t.segment.parent);
  }

  private onVisible(entries: VisibilityEntry[]): void {
    const center = this.env.viewportHeight() / 2;
    const distance = (e: VisibilityEntry) =>
      Math.abs((e.boundingClientRect.top + e.boundingClientRect.bottom) / 2 - center);
    // Entries arrive in document order, which would serve the margin above the viewport
    // before the text the reader is looking at.
    for (const entry of [...entries].sort((a, b) => distance(a) - distance(b))) {
      for (const t of [...(this.byTarget.get(entry.target) ?? [])]) {
        if (entry.isIntersecting && !t.request) {
          if (isIntact(t.segment)) this.send(t, true);
          else this.drop(t);
        } else if (!entry.isIntersecting && t.request) {
          this.post({ type: "cancel", id: t.request.id });
        }
      }
    }
    this.onChange?.();
  }

  private onMutations(records: MutationRecord[]): void {
    let removed = false;
    for (const record of records) {
      removed ||= record.removedNodes.length > 0;
      const nodes = record.type === "childList" ? Array.from(record.addedNodes) : [record.target];
      if (!this.active) continue;
      for (const node of nodes) {
        if (!node.isConnected || this.ownership.isInsideOwned(node)) continue;
        this.rescan(node);
      }
    }
    if (removed) this.forgetDisplaced();
    this.onChange?.();
  }

  /** A framework updated an original text node: bring it back and translate the new text. */
  private onOriginalChanged(segment: Segment): void {
    this.unwatchOriginals(segment);
    const applied = this.ownership.appliedOf(segment);
    if (!applied) return;
    this.ownership.restore(applied);
    if (this.active && segment.parent.isConnected) this.rescan(segment.parent);
    this.onChange?.();
  }

  private unwatchOriginals(segment: Segment): void {
    this.originalWatchers.get(segment)?.disconnect();
    this.originalWatchers.delete(segment);
  }

  /**
   * Lets go of segments whose nodes the page removed or moved. Removed ones would leak
   * the detached DOM on infinite-scroll pages; moved ones stay claimed, so the rescan
   * of their new place would skip them and they would never be translated.
   */
  private forgetDisplaced(): void {
    for (const t of this.tracked()) {
      const { parent, nodes } = t.segment;
      if (parent.isConnected && nodes.every((n) => n.parentNode === parent)) continue;
      if (t.request) this.post({ type: "cancel", id: t.request.id });
      this.untrack(t);
      this.ownership.release(t.segment);
      if (!this.active) continue;
      for (const node of nodes) if (node.isConnected) this.rescan(node);
    }
    for (const segment of this.ownership.forgetDetached()) this.unwatchOriginals(segment);
    this.pruneWatched();
  }

  private rescan(node: Node): void {
    const root = blockAncestor(node);
    if (root) this.rescanRoots.add(root);
    if (!this.rescanRoots.size || this.cancelRescan) return;
    this.cancelRescan = this.env.later(() => {
      this.cancelRescan = undefined;
      const roots = [...this.rescanRoots];
      this.rescanRoots.clear();
      for (const root of roots) {
        if (!root.isConnected || roots.some((r) => r !== root && r.contains(root))) continue;
        this.scan(root);
      }
    });
  }

  private connect(): PortLike {
    if (this.port) return this.port;
    const port = this.env.connect();
    port.onMessage.addListener((msg) => this.onResponse(msg));
    port.onDisconnect.addListener(() => {
      if (this.port !== port) return;
      this.port = undefined;
      // The background went away (extension reload or MV3 worker shutdown).
      this.requeue();
      this.onChange?.();
    });
    this.port = port;
    return port;
  }

  private requeue(): void {
    for (const t of [...this.requests.values()]) {
      const { lazy } = t.request!;
      this.requests.delete(t.request!.id);
      this.highlight?.delete(t.request!.range);
      t.request = undefined;
      if (!isIntact(t.segment)) this.drop(t);
      // The reader may have scrolled away while it was in flight.
      else if (lazy) this.wait(t);
      else this.send(t, false);
    }
  }

  private post(message: PortRequest): void {
    // The request stays in `requests`, so resume() sends it.
    if (this.suspended) return;
    this.connect().postMessage(message);
  }

  private send(t: Tracked, lazy: boolean): void {
    const id = this.nextId++;
    const range = this.doc.createRange();
    range.setStartBefore(t.segment.nodes[0]!);
    range.setEndAfter(t.segment.nodes[t.segment.nodes.length - 1]!);
    this.highlight?.add(range);
    t.request = { id, range, lazy };
    this.requests.set(id, t);
    const context = this.doc.title.replace(/\s+/g, " ").trim().slice(0, MAX_CONTEXT_LENGTH);
    const { sourceLang, targetLang } = this.languages;
    this.post({ type: "translate", id, text: t.segment.source, shape: shapeOf(t.segment), context, sourceLang, targetLang });
  }

  private watchOriginals(applied: AppliedSegment): void {
    const nodes = [...applied.segment.nodes, ...[...applied.originalChildren.values()].flat()];
    const texts = nodes.filter((n) => n.nodeType === Node.TEXT_NODE && !n.isConnected);
    if (!texts.length) return;
    const observer = new (this.doc.defaultView!.MutationObserver)(() => this.onOriginalChanged(applied.segment));
    for (const text of texts) observer.observe(text, { characterData: true });
    this.originalWatchers.set(applied.segment, observer);
  }

  private onResponse(msg: PortResponse): void {
    this.settle(msg);
    this.onChange?.();
  }

  private settle(msg: PortResponse): void {
    const t = this.requests.get(msg.id);
    if (!t) return;
    this.requests.delete(msg.id);
    this.highlight?.delete(t.request!.range);
    t.request = undefined;
    if (msg.type === "cancelled") {
      if (isIntact(t.segment)) this.wait(t);
      else this.drop(t);
      return;
    }
    this.untrack(t);
    const outcome = msg.type === "result" ? this.ownership.apply(t.segment, msg.translation) : "failed";
    if (outcome === "applied") {
      if (msg.type === "result") this.engineOf.set(t.segment, msg.engine);
      this.watchOriginals(this.ownership.appliedOf(t.segment)!);
      return;
    }
    if (outcome === "changed" || !isIntact(t.segment)) {
      // The failure was for text the page has since replaced; the new text deserves a try.
      this.drop(t);
    } else {
      this.failedBlocks.add(new WeakRef(t.segment.parent));
      this.lastError = msg.type === "error" ? msg.message : PLACEHOLDER_MISFIT;
      this.ownership.release(t.segment);
      console.warn("[in-situ-translator] translation failed:", this.lastError);
    }
  }
}
