// @vitest-environment happy-dom
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PortRequest, PortResponse } from "./messages";
import { isIntact, type AppliedSegment } from "./dom";
import { containerElement, isLeafElement, isSkipped, isVerbatim } from "./segment";
import { PageTranslator, type PageEnvironment, type PortLike, type VisibilityEntry } from "./page";

vi.mock("wxt/browser", () => ({ browser: {} }));

const JAPANESE = { sourceLang: "en", targetLang: "ja" };
const FRENCH = { sourceLang: "en", targetLang: "fr" };

/** The background as the page sees it: requests it holds and which ones the page withdrew. */
class FakePort implements PortLike {
  outstanding = new Map<number, { text: string; targetLang: string; cancelRequested: boolean }>();
  closed = false;
  private messageListeners: ((m: PortResponse) => void)[] = [];
  private disconnectListeners: (() => void)[] = [];
  onMessage = { addListener: (l: (m: PortResponse) => void) => void this.messageListeners.push(l) };
  onDisconnect = { addListener: (l: () => void) => void this.disconnectListeners.push(l) };

  postMessage(message: PortRequest): void {
    expect(this.closed).toBe(false);
    if (message.type === "translate") {
      expect(this.outstanding.has(message.id)).toBe(false);
      this.outstanding.set(message.id, { text: message.text, targetLang: message.targetLang, cancelRequested: false });
    } else {
      const entry = this.outstanding.get(message.id);
      if (entry) entry.cancelRequested = true;
    }
  }

  disconnect(): void {
    this.closed = true;
  }

  reply(id: number, type: PortResponse["type"]): void {
    const entry = this.outstanding.get(id)!;
    this.outstanding.delete(id);
    const message: PortResponse =
      type === "result"
        ? { type, id, translation: `訳${entry.text}`, engine: "server" }
        : type === "error"
          ? { type, id, message: "boom" }
          : { type, id };
    this.messageListeners.forEach((l) => l(message));
  }

  dropFromBackground(): void {
    this.closed = true;
    this.outstanding.clear();
    this.disconnectListeners.forEach((l) => l());
  }
}

class FakeEnvironment implements PageEnvironment {
  ports: FakePort[] = [];
  observed = new Set<Element>();
  /** Held weakly, as an IntersectionObserver keeps nothing alive the page has removed. */
  visible = new WeakSet<Element>();
  /** Vertical position reported for each target; 0 unless a test places it. */
  tops = new WeakMap<Element, number>();
  private queue: VisibilityEntry[] = [];
  private callback: ((entries: VisibilityEntry[]) => void) | undefined;
  private timers: (() => void)[] = [];

  get port(): FakePort | undefined {
    const last = this.ports[this.ports.length - 1];
    return last && !last.closed ? last : undefined;
  }

  connect(): PortLike {
    const port = new FakePort();
    this.ports.push(port);
    return port;
  }

  observeVisibility(callback: (entries: VisibilityEntry[]) => void) {
    this.callback = callback;
    return {
      // Like IntersectionObserver, observing an element already observed reports nothing.
      observe: (target: Element) => {
        if (this.observed.has(target)) return;
        this.observed.add(target);
        this.report(target);
      },
      unobserve: (target: Element) => void this.observed.delete(target),
      disconnect: () => this.observed.clear(),
    };
  }

  setVisible(target: Element, visible: boolean): void {
    // Like IntersectionObserver, report only changes.
    if (this.visible.has(target) === visible) return;
    if (visible) this.visible.add(target);
    else this.visible.delete(target);
    if (this.observed.has(target)) this.report(target);
  }

  private report(target: Element): void {
    const top = this.tops.get(target) ?? 0;
    this.queue.push({ target, isIntersecting: this.visible.has(target), boundingClientRect: { top, bottom: top + 20 } });
  }

  get pendingTimers(): number {
    return this.timers.length;
  }

  later(callback: () => void): () => void {
    this.timers.push(callback);
    return () => {
      this.timers = this.timers.filter((t) => t !== callback);
    };
  }

  viewportHeight(): number {
    return 800;
  }

  /** Delivers observer entries, mutation records and timers until nothing is left. */
  async flush(): Promise<void> {
    for (let round = 0; round < 20; round++) {
      await new Promise((r) => setTimeout(r, 0));
      const entries = this.queue.filter((e) => this.observed.has(e.target));
      this.queue = [];
      const timers = this.timers;
      this.timers = [];
      if (!entries.length && !timers.length) return;
      if (entries.length) this.callback?.(entries);
      timers.forEach((t) => t());
    }
    throw new Error("the page kept scheduling work");
  }
}

const word = fc.stringMatching(/^[A-Za-z]{1,5}$/);
const inline = fc.oneof(
  word,
  word.map((w) => `<a href="/x">${w}</a>`),
  fc.tuple(word, word).map(([a, b]) => `<b>${a} <em>${b}</em></b>`),
  word.map((w) => `<code>${w}</code>`),
  fc.constant("<br>"),
);
const block = fc
  .tuple(fc.constantFrom("p", "li", "h2"), word, fc.array(inline, { maxLength: 3 }))
  .map(([tag, lead, rest]) => `<${tag}>${lead} ${rest.join(" ")}</${tag}>`);
const page = fc
  .array(
    fc.oneof(
      block,
      block.map((b) => `<div>${b}</div>`),
      word.map((w) => `<pre>${w}</pre>`),
      word.map((w) => `<x-host data-shadow="${w}"></x-host>`),
    ),
    {
    minLength: 1,
    maxLength: 6,
  })
  // Repeat a block now and then: identical texts must still be told apart.
  .chain((blocks) => fc.boolean().map((repeat) => (repeat ? [...blocks, blocks[0]!] : blocks).join("")));

type Action =
  | { kind: "visible"; pick: number; value: boolean }
  | { kind: "reply"; pick: number; type: "result" | "error" | "cancelled" }
  | { kind: "disconnect" }
  | { kind: "mutate"; pick: number; op: MutationOp }
  /** Edits a text node the page rendered and no longer shows, as a framework that kept it would. */
  | { kind: "editDetached"; pick: number }
  | { kind: "toggle"; pick: number; op: MutationOp }
  | { kind: "bfcache"; pick: number; op: MutationOp }
  | { kind: "retry" }
  | { kind: "language" }
  | { kind: "flush" };

const mutationOp = fc.constantFrom<MutationOp>("edit", "remove", "insert", "swap", "insertInShadow", "move");

const action: fc.Arbitrary<Action> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ kind: fc.constant("visible" as const), pick: fc.nat(), value: fc.boolean() }) },
  fc.record({ kind: fc.constant("reply" as const), pick: fc.nat(), type: fc.constantFrom("result" as const, "error" as const, "cancelled" as const) }),
  fc.constant({ kind: "disconnect" as const }),
  fc.record({ kind: fc.constant("mutate" as const), pick: fc.nat(), op: mutationOp }),
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("editDetached" as const), pick: fc.nat() }) },
  fc.record({ kind: fc.constant("toggle" as const), pick: fc.nat(), op: mutationOp }),
  fc.record({ kind: fc.constant("bfcache" as const), pick: fc.nat(), op: mutationOp }),
  fc.constant({ kind: "retry" as const }),
  fc.constant({ kind: "language" as const }),
  fc.constant({ kind: "flush" as const }),
);

function pickFrom<T>(items: Iterable<T>, pick: number): T | undefined {
  const list = [...items];
  return list.length ? list[pick % list.length] : undefined;
}

/**
 * Translators not yet stopped. All share one document, so one left running by a test that
 * failed midway, or by a failing run fast-check shrinks, would act on the next one's page.
 */
const running = new Set<PageTranslator>();

const statusOf = (t: PageTranslator) => ({ active: t.hasTranslations, pending: t.pending, engines: t.engines, lastError: t.lastError });
/** What each translator last told its onChange listener, as the badge would show it. */
const reported = new WeakMap<PageTranslator, ReturnType<typeof statusOf>>();

function startTranslator(env: FakeEnvironment): PageTranslator {
  const translator = new PageTranslator(document, JAPANESE, env);
  reported.set(translator, statusOf(translator));
  translator.onChange = () => reported.set(translator, statusOf(translator));
  running.add(translator);
  return translator;
}

function stopTranslators(): void {
  for (const translator of running) translator.restore();
  running.clear();
}

afterEach(stopTranslators);

/** Collects garbage where the runtime allows it (`--expose-gc`); the unit tests run so. */
const gc = (globalThis as { gc?: () => void }).gc;

/**
 * Those of `refs` still alive, off the page, once garbage is collected. What is released
 * only as pending tasks finish needs a few rounds, and a WeakRef keeps its target alive
 * until the current task ends.
 */
async function keptAlive(refs: WeakRef<Node>[]): Promise<WeakRef<Node>[]> {
  let kept = refs;
  for (let pass = 0; pass < 10 && kept.length; pass++) {
    await new Promise((r) => setTimeout(r, 0));
    gc!();
    kept = kept.filter((ref) => ref.deref()?.isConnected === false);
  }
  return kept;
}

/**
 * Those of `removed` outside what the translations on the page keep. A function of its own,
 * so the nodes it looks at are not left in the caller's frame while garbage is collected.
 */
function notHeldByTranslations(removed: WeakRef<Node>[], translator: PageTranslator): WeakRef<Node>[] {
  const held = translator.ownership
    .appliedSegments()
    .flatMap((a) => [a.segment.parent, ...a.segment.nodes, ...[...a.originalChildren.values()].flat()]);
  return removed.filter((ref) => {
    const node = ref.deref();
    return node && !held.some((n) => composedContains(n, node));
  });
}

/** `contains` that also looks through shadow roots to their hosts. */
function composedContains(ancestor: Node, node: Node): boolean {
  for (let n: Node | null = node; n; n = n.parentNode ?? (n as ShadowRoot).host ?? null) {
    if (n === ancestor) return true;
  }
  return false;
}

type MutationOp = "edit" | "remove" | "insert" | "swap" | "insertInShadow" | "move";

/** Every element and shadow root under `root`, crossing into open shadow roots. */
function allElements(root: Element | ShadowRoot): Element[] {
  const out: Element[] = [];
  for (const el of root.querySelectorAll("*")) {
    out.push(el);
    if (el.shadowRoot) out.push(...allElements(el.shadowRoot));
  }
  return out;
}

function attachShadows(root: Element): void {
  for (const host of root.querySelectorAll("x-host")) {
    const word = host.getAttribute("data-shadow");
    // Text directly in the root as well as in blocks, since both occur in components.
    host.attachShadow({ mode: "open" }).innerHTML = `${word} direct <b>bold</b><p>${word} shadow</p>`;
  }
}

/** The page as the reader sees it, shadow trees included. */
function snapshot(root: Element | ShadowRoot): string {
  return root.innerHTML + allElements(root).map((el) => (el.shadowRoot ? `[${snapshot(el.shadowRoot)}]` : "")).join("");
}

/** Changes the page as `op` says; returns the node it took off the page, if any. */
function mutate(doc: Document, pick: number, op: MutationOp): Node | undefined {
  const elements = allElements(doc.body);
  const el = pickFrom(elements, pick);
  if (op === "insertInShadow") {
    const shadow = pickFrom(elements.flatMap((e) => (e.shadowRoot ? [e.shadowRoot] : [])), pick);
    const p = doc.createElement("p");
    p.textContent = `Shadowed ${pick}`;
    (shadow ?? doc.body).append(p);
  } else if (op === "insert" || !el) {
    const p = doc.createElement("p");
    p.textContent = `Added ${pick}`;
    (el?.parentNode ?? doc.body).insertBefore(p, el ?? null);
  } else if (op === "edit") {
    const text = pickFrom(
      [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE),
      pick,
    );
    if (text) text.textContent = `${text.textContent}Z`;
  } else if (op === "move") {
    // Move a node, element or text, under another element that does not contain it.
    const nodes = elements.flatMap((e) => [e, ...[...e.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE)]);
    const node = pickFrom(nodes, pick)!;
    const destination = pickFrom(
      elements.filter((e) => !composedContains(node, e)),
      Math.floor(pick / 7),
    );
    destination?.append(node);
  } else if (op === "remove") {
    el.remove();
    return el;
  } else {
    const replacement = doc.createElement("em");
    replacement.append(...el.childNodes);
    el.replaceWith(replacement);
    return el;
  }
  return undefined;
}

function insideSkipped(el: Element | null, root: Element | ShadowRoot): boolean {
  for (; el && el !== root; el = el.parentElement) if (isSkipped(el)) return true;
  return false;
}

/** Text the page should end up translating: every text node with a letter outside skipped regions, shadow trees under them included. */
function translatableTextNodes(root: Element | ShadowRoot): Node[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const out: Node[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (/\p{L}/u.test(n.textContent ?? "") && !insideSkipped(n.parentElement, root)) out.push(n);
  }
  for (const el of root.querySelectorAll("*")) {
    if (!el.shadowRoot || insideSkipped(el, root)) continue;
    let verbatim = false;
    for (let a: Element | null = el; a && a !== root; a = a.parentElement) verbatim ||= isVerbatim(a);
    if (!verbatim) out.push(...translatableTextNodes(el.shadowRoot));
  }
  return out;
}

/** Holds once observer entries are delivered: the background is asked to drop requests the reader scrolled away from. */
function checkWithdrawn(env: FakeEnvironment, translator: PageTranslator): void {
  const port = env.port;
  for (const [id, segment] of translator.stats().requested) {
    const target = containerElement(segment.parent);
    if (!env.visible.has(target)) expect(port!.outstanding.get(id)!.cancelRequested, `not withdrawn: ${segment.text}`).toBe(true);
  }
}

function checkInvariants(env: FakeEnvironment, translator: PageTranslator): void {
  const stats = translator.stats();
  // Each request the page still waits for is held by the background, at most once.
  const port = env.port;
  for (const id of stats.requested.keys()) expect(port?.outstanding.has(id)).toBe(true);
  // An element is observed exactly while the page has lazy segments under it.
  expect(new Set(stats.observed)).toEqual(env.observed);
  // The mutation observer holds only the body and open shadow roots.
  for (const node of stats.watched) expect(node === document.body || node instanceof ShadowRoot).toBe(true);
  // The popup names an engine exactly while one of its translations is on the page.
  expect(translator.engines).toEqual(translator.ownership.size ? ["server"] : []);
  // Every change the popup and the badge show was announced.
  expect(reported.get(translator), "state changed without onChange").toEqual(statusOf(translator));
}

describe("PageTranslator state machine", () => {
  it("keeps its bookkeeping consistent, leaks nothing, and translates everything once the page settles", async () => {
    await fc.assert(
      fc.asyncProperty(page, fc.array(action, { maxLength: 30 }), async (html, actions) => {
        // What the page took off itself, to check nothing keeps it alive in the end.
        const removed: WeakRef<Node>[] = [];
        // The run goes in a function of its own: a suspended async frame can keep stale
        // references to nodes in its registers, which would look like leaks.
        const { translator, mutated, original } = await (async () => {
          stopTranslators();
          document.body.innerHTML = html;
          attachShadows(document.body);
          const original = snapshot(document.body);
          const env = new FakeEnvironment();
          // Every text node the page has shown, as a framework would keep them. Held weakly, so
          // the test itself keeps nothing alive that the translator should have let go of.
          const rendered: WeakRef<Text>[] = [];
          const seen = new WeakSet<Text>();
          const remember = () => {
            for (const root of [document.body, ...allElements(document.body).flatMap((e) => (e.shadowRoot ? [e.shadowRoot] : []))]) {
              const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
              for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
                if (!seen.has(n)) rendered.push(new WeakRef(n));
                seen.add(n);
              }
            }
          };
          const mutatePage = (pick: number, op: MutationOp) => {
            const node = mutate(document, pick, op);
            if (node) removed.push(new WeakRef(node));
          };
          remember();
          const translator = startTranslator(env);
          translator.translatePage();
          await env.flush();
          let mutated = false;
          // A failed request is retried only on request; until then its text stays in the original language.
          const failed = new Set<Node>();
          let languages = JAPANESE;

          for (const a of actions) {
            if (a.kind === "visible") {
              // Scrolling changes what is on screen: show a hidden element or hide a shown one.
              const target = pickFrom([...env.observed].filter((t) => env.visible.has(t) !== a.value), a.pick);
              if (target) env.setVisible(target, a.value);
            } else if (a.kind === "reply") {
              const port = env.port;
              const id = port && pickFrom(port.outstanding.keys(), a.pick);
              if (id === undefined) continue;
              const type = a.type === "cancelled" && !port!.outstanding.get(id)!.cancelRequested ? "result" : a.type;
              const segment = translator.stats().requested.get(id);
              // An error for text the page has since changed is not a failure: the new text gets its own try.
              if (type === "error" && segment && isIntact(segment)) segment.nodes.forEach((n) => failed.add(n));
              port!.reply(id, type);
            } else if (a.kind === "disconnect") {
              env.port?.dropFromBackground();
            } else if (a.kind === "mutate") {
              mutatePage(a.pick, a.op);
              mutated = true;
            } else if (a.kind === "toggle") {
              translator.restore();
              failed.clear();
              expect(translator.lastError).toBeUndefined();
              const ports = env.ports.length;
              expect(env.port).toBeUndefined();
              expect(env.observed.size).toBe(0);
              expect(translator.hasTranslations).toBe(false);
              // A restored page is left alone, whatever it does meanwhile.
              mutatePage(a.pick, a.op);
              mutated = true;
              await env.flush();
              expect(env.pendingTimers).toBe(0);
              expect(env.ports.length).toBe(ports);
              expect(translator.stats()).toMatchObject({ tracked: 0, observed: [], watched: [] });
              expect(translator.ownership.size).toBe(0);
              translator.translatePage();
            } else if (a.kind === "language") {
              languages = languages === JAPANESE ? FRENCH : JAPANESE;
              translator.setLanguages(languages);
              // Everything is restored and asked for again, failures included.
              failed.clear();
              expect(translator.lastError).toBeUndefined();
              await env.flush();
              for (const r of env.port?.outstanding.values() ?? []) expect(r.targetLang).toBe(languages.targetLang);
            } else if (a.kind === "editDetached") {
              const text = pickFrom(
                rendered.flatMap((ref) => {
                  const n = ref.deref();
                  return n && !n.isConnected ? [n] : [];
                }),
                a.pick,
              );
              if (text) {
                text.data = `${text.data}Z`;
                mutated = true;
              }
            } else if (a.kind === "retry") {
              translator.retry();
              // Released failures are claimed again and settle like any other segment.
              failed.clear();
              expect(translator.lastError).toBeUndefined();
            } else if (a.kind === "bfcache") {
              const before = env.port;
              const ports = env.ports.length;
              translator.suspend();
              expect(before?.closed ?? true).toBe(true);
              // Page scripts may still change the page in their own pagehide handlers.
              mutatePage(a.pick, a.op);
              mutated = true;
              await env.flush();
              expect(env.ports.length, "opened a port while in the back-forward cache").toBe(ports);
              translator.resume();
            } else {
              await env.flush();
              checkWithdrawn(env, translator);
              for (const target of env.observed) expect(target.isConnected).toBe(true);
              // Nothing the page removed stays reachable from the translator.
              for (const [where, nodes] of Object.entries(translator.stats().held)) {
                for (const node of nodes) expect(node.isConnected, `detached node held in ${where}`).toBe(true);
              }
            }
            checkInvariants(env, translator);
            remember();
          }

          // Let the page settle: everything visible, every request answered.
          for (let round = 0; round < 50; round++) {
            await env.flush();
            for (const target of env.observed) env.setVisible(target, true);
            await env.flush();
            const port = env.port;
            if (!port || port.outstanding.size === 0) {
              if (env.observed.size === 0) break;
              continue;
            }
            for (const id of [...port.outstanding.keys()]) port.reply(id, "result");
          }
          checkInvariants(env, translator);
          for (const [where, nodes] of Object.entries(translator.stats().held)) {
            for (const node of nodes) expect(node.isConnected, `detached node held in ${where}`).toBe(true);
          }
          expect(translator.stats().tracked).toBe(0);
          expect(env.observed.size).toBe(0);
          const untranslated: Node[] = [];
          for (const node of translatableTextNodes(document.body)) {
            const applied = translator.ownership.lookup(node);
            if (!applied) {
              untranslated.push(node);
              continue;
            }
            // A translation of text the page has since updated is stale.
            expect(originalSource(applied), "translation of outdated text").toBe(applied.segment.source);
          }
          // Text left in the original language is reported in the popup.
          if (untranslated.length) expect(translator.lastError).toBeDefined();
          for (const node of untranslated) {
            const exempt = [...failed].some((n) => n === node || n.contains(node));
            expect(exempt, `untranslated: ${node.textContent}`).toBe(true);
            // Released, so a later rescan or a selection can still translate it.
            expect(translator.ownership.isOwned(node), `still claimed: ${node.textContent}`).toBe(false);
          }
          return { translator, mutated, original };
        })();

        // Only where the runtime lets a test collect garbage (`--expose-gc`). A translation
        // on the page keeps its block and the originals it replaced, even ones the page has
        // since removed, to put them back on restore.
        if (gc) {
          const leaked = await keptAlive(notHeldByTranslations(removed, translator));
          expect(leaked.map((ref) => ref.deref()?.textContent), "kept alive after the page removed them").toEqual([]);
        }

        translator.restore();
        if (!mutated) expect(snapshot(document.body)).toBe(original);
      }),
    );
  });

  it("asks again in the new language for a failed paragraph and one in flight, ignoring the old answer", async () => {
    document.body.innerHTML = `<p>First</p><p>Second</p>`;
    const env = new FakeEnvironment();
    const translator = startTranslator(env);
    translator.translatePage();
    for (const target of env.observed) env.setVisible(target, true);
    await env.flush();
    const old = env.port!;
    const [failing, pending] = [...old.outstanding.keys()];
    old.reply(failing!, "error");
    expect(translator.lastError).toBe("boom");

    translator.setLanguages(FRENCH);
    for (const target of env.observed) env.setVisible(target, true);
    await env.flush();
    old.reply(pending!, "result");
    expect(document.body.textContent).toBe("FirstSecond");
    expect(translator.lastError).toBeUndefined();
    const asked = [...env.port!.outstanding.values()].map((r) => `${r.targetLang}:${r.text}`);
    expect(asked.sort()).toEqual(["fr:First", "fr:Second"]);
  });

  it("retries what is left of a failed paragraph the page cut down", async () => {
    document.body.innerHTML = `<p>Read the <a href="/guide">guide</a> first.</p>`;
    const env = new FakeEnvironment();
    const translator = startTranslator(env);
    translator.translatePage();
    for (const target of env.observed) env.setVisible(target, true);
    await env.flush();
    for (const id of [...env.port!.outstanding.keys()]) env.port!.reply(id, "error");
    expect(translator.lastError).toBe("boom");

    document.querySelector("a")!.remove();
    await env.flush();

    translator.retry();
    for (const target of env.observed) env.setVisible(target, true);
    await env.flush();
    expect([...env.port!.outstanding.values()].map((r) => r.text)).toEqual(["Read the first."]);
    expect(translator.lastError).toBeUndefined();
  });

  it("retries the part of a failed paragraph that was not translated again another way", async () => {
    document.body.innerHTML = `<p>Read the <a href="/guide">guide</a> first.</p>`;
    const p = document.querySelector("p")!;
    const env = new FakeEnvironment();
    const translator = startTranslator(env);
    translator.translateNow(p);
    await env.flush();
    for (const id of [...env.port!.outstanding.keys()]) env.port!.reply(id, "error");

    p.insertBefore(document.createElement("div"), p.querySelector("a"));
    const range = document.createRange();
    range.selectNode(p.querySelector("a")!);
    translator.translateNow(p, range);
    await env.flush();

    const before = new Set(env.port!.outstanding.keys());
    translator.retry();
    await env.flush();
    const sent = [...env.port!.outstanding].filter(([id]) => !before.has(id)).map(([, r]) => r.text);
    expect(sent).toContain("Read the");
  });

  it.skipIf(!gc)("lets go of a translated selection the page removed", async () => {
    document.body.innerHTML = `<p>Gone soon</p>`;
    const env = new FakeEnvironment();
    const translator = startTranslator(env);
    // In a function of its own, so no stale reference to the paragraph stays in this frame.
    const gone = await (async () => {
      const p = document.querySelector("p")!;
      translator.translateNow(p);
      await env.flush();
      for (const id of [...env.port!.outstanding.keys()]) env.port!.reply(id, "result");
      expect(p.textContent).toBe("訳Gone soon");
      // Its own changes are delivered first, so only the removal below can let it go.
      await env.flush();
      p.remove();
      await env.flush();
      return new WeakRef<Node>(p);
    })();
    expect(await keptAlive([gone])).toEqual([]);
  });

  it("lets go of a translated paragraph the page removed from the shadow root of a picked host", async () => {
    document.body.innerHTML = `<x-host></x-host>`;
    const host = document.querySelector("x-host")!;
    host.attachShadow({ mode: "open" }).innerHTML = `<p>Inside</p><p>Stays</p>`;
    const env = new FakeEnvironment();
    const translator = startTranslator(env);
    translator.translateNow(host);
    await env.flush();
    for (const id of [...env.port!.outstanding.keys()]) env.port!.reply(id, "result");
    // Its own changes are delivered first, so only the removal below can let it go.
    await env.flush();
    expect(translator.ownership.size).toBe(2);
    host.shadowRoot!.querySelector("p")!.remove();
    await env.flush();
    expect(translator.ownership.size).toBe(1);
  });

  it("lets go of a translated selection in a shadow root whose host the page removed", async () => {
    document.body.innerHTML = `<div><x-host></x-host></div>`;
    const env = new FakeEnvironment();
    const translator = startTranslator(env);
    // In a function of its own, so no stale reference to the host stays in this frame.
    const gone = await (async () => {
      const host = document.querySelector("x-host")!;
      host.attachShadow({ mode: "open" }).innerHTML = `<p>Inside</p>`;
      const p = host.shadowRoot!.querySelector("p")!;
      translator.translateNow(p);
      await env.flush();
      for (const id of [...env.port!.outstanding.keys()]) env.port!.reply(id, "result");
      expect(p.textContent).toBe("訳Inside");
      // Its own changes are delivered first, so only the removal below can let it go.
      await env.flush();
      host.remove();
      await env.flush();
      return new WeakRef<Node>(host);
    })();
    expect(translator.ownership.size).toBe(0);
    if (gc) expect(await keptAlive([gone])).toEqual([]);
  });

  it.skipIf(!gc)("lets go of a failed paragraph the page removed", async () => {
    document.body.innerHTML = `<p>Gone soon</p>`;
    const env = new FakeEnvironment();
    const translator = startTranslator(env);
    // In a function of its own, so no stale reference to the paragraph stays in this frame.
    const gone = await (async () => {
      const p = document.querySelector("p")!;
      translator.translateNow(p);
      await env.flush();
      for (const id of [...env.port!.outstanding.keys()]) env.port!.reply(id, "error");
      p.remove();
      await env.flush();
      return new WeakRef<Node>(p);
    })();
    expect(await keptAlive([gone])).toEqual([]);
    expect(translator.lastError).toBe("boom");
  });

  it("does not retry a failed selection whose paragraph the page removed", async () => {
    document.body.innerHTML = `<p>Gone soon</p><p>Stays</p>`;
    const gone = document.querySelector("p")!;
    const stays = document.querySelector("p:last-child")!;
    const env = new FakeEnvironment();
    const translator = startTranslator(env);
    translator.translateNow(gone);
    translator.translateNow(stays);
    await env.flush();
    for (const id of [...env.port!.outstanding.keys()]) env.port!.reply(id, "error");
    gone.remove();
    await env.flush();
    expect(translator.stats().failed).toEqual([stays]);

    translator.retry();
    await env.flush();
    expect([...env.port!.outstanding.values()].map((r) => r.text)).toEqual(["Stays"]);
  });

  it("sends a retried paragraph at once, even one scrolled out of view", async () => {
    document.body.innerHTML = `<p>Far away</p>`;
    const env = new FakeEnvironment();
    const translator = startTranslator(env);
    translator.translatePage();
    for (const target of env.observed) env.setVisible(target, true);
    await env.flush();
    for (const id of [...env.port!.outstanding.keys()]) env.port!.reply(id, "error");
    env.setVisible(document.querySelector("p")!, false);
    await env.flush();

    translator.retry();
    await env.flush();
    expect([...env.port!.outstanding.values()].map((r) => r.text)).toEqual(["Far away"]);
  });

  it("translates again text that a framework updated in a node the translation took off the page", async () => {
    document.body.innerHTML = `<p id="held">3 comments</p><p id="inline">Read <a href="/x">3 items</a> now</p>`;
    const held = document.querySelector("#held")!.firstChild as Text;
    const inline = document.querySelector("#inline a")!.firstChild as Text;
    const env = new FakeEnvironment();
    const translator = startTranslator(env);
    translator.translatePage();
    await env.flush();
    await answerAll(env);
    expect(document.querySelector("#held")!.textContent).toBe("訳3 comments");

    held.data = "5 comments";
    inline.data = "5 items";
    await env.flush();
    expect(await answerAll(env)).toEqual(["5 comments", "Read <x0>5 items</x0> now"]);
    expect(document.querySelector("#held")!.textContent).toBe("訳5 comments");
    expect(document.querySelector("#inline")!.textContent).toBe("訳Read 5 items now");

    translator.restore();
    expect(document.body.innerHTML).toBe(`<p id="held">5 comments</p><p id="inline">Read <a href="/x">5 items</a> now</p>`);
  });

  it("requests the visible segments nearest the middle of the viewport first", async () => {
    await fc.assert(
      fc.asyncProperty(fc.uniqueArray(fc.integer({ min: -400, max: 1200 }), { minLength: 1, maxLength: 8 }), async (tops) => {
        document.body.innerHTML = tops.map((_, i) => `<p>Para ${i}</p>`).join("");
        const paragraphs = [...document.body.children];
        const env = new FakeEnvironment();
        paragraphs.forEach((p, i) => {
          env.tops.set(p, tops[i]!);
          env.visible.add(p);
        });
        startTranslator(env).translatePage();
        await env.flush();
        const center = env.viewportHeight() / 2;
        const distance = (i: number) => Math.abs(tops[i]! + 10 - center);
        const sent = [...env.port!.outstanding.values()].map((r) => Number(r.text.split(" ")[1]));
        expect(sent.map(distance)).toEqual(sent.map(distance).sort((a, b) => a - b));
        expect(sent.length).toBe(tops.length);
      }),
    );
  });
});

/** Shows every hidden target, then answers every request; returns the texts that were asked for. */
async function answerAll(env: FakeEnvironment): Promise<string[]> {
  for (const target of env.observed) env.setVisible(target, true);
  await env.flush();
  const texts = [...env.port!.outstanding.values()].map((r) => r.text).sort();
  for (const id of [...env.port!.outstanding.keys()]) env.port!.reply(id, "result");
  await env.flush();
  return texts;
}

/** What a translated segment would restore, serialised as it was sent, from the page's current nodes. */
function originalSource(applied: AppliedSegment): string {
  const { elements } = applied.segment;
  const serialize = (nodes: Node[]): string =>
    nodes
      .map((n) => {
        if (n.nodeType === Node.TEXT_NODE) return (n as Text).data;
        const el = n as Element;
        const i = elements.indexOf(el);
        if (i === -1) return "";
        if (isLeafElement(el) && !isVerbatim(el)) return `<x${i}/>`;
        const inner = isVerbatim(el) ? (el.textContent ?? "") : serialize(applied.originalChildren.get(el) ?? []);
        return `<x${i}>${inner}</x${i}>`;
      })
      .join("");
  return serialize(applied.segment.nodes).replace(/\s+/g, " ").trim();
}
