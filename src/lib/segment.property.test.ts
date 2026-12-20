// @vitest-environment happy-dom
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { collectSegments, isSkipped, parseTranslation, type Token } from "./segment";

const stripPlaceholders = (s: string) => s.replace(/<\/?x\d+\/?>/g, "");

const word = fc.stringMatching(/^[A-Za-z]{1,5}$/);
const filler = fc.constantFrom("", " ", "  ", "\n", "12", "—");

/** Random page markup: blocks, inline runs, skipped regions and nesting of all of them. */
const markup: fc.Arbitrary<string> = fc.letrec<{ block: string; inline: string }>((tie) => ({
  inline: fc.oneof(
    { depthSize: "small" },
    fc.tuple(word, filler).map(([w, f]) => `${w}${f}`),
    filler,
    fc.tuple(fc.constantFrom("a", "b", "em", "span"), fc.array(tie("inline"), { maxLength: 3 })).map(
      ([tag, kids]) => `<${tag}>${kids.join(" ")}</${tag}>`,
    ),
    word.map((w) => `<code>${w}</code>`),
    fc.constantFrom("<br>", "<img alt=\"\">", "<!-- c -->"),
    word.map((w) => `<span class="notranslate">${w}</span>`),
  ),
  block: fc.oneof(
    { depthSize: "small" },
    fc.tuple(fc.constantFrom("p", "div", "li", "h2", "td"), fc.array(fc.oneof(tie("inline"), tie("block")), { maxLength: 4 })).map(
      ([tag, kids]) => `<${tag}>${kids.join(" ")}</${tag}>`,
    ),
    fc.tuple(fc.constantFrom("pre", "script", "textarea"), word).map(([tag, w]) => `<${tag}>${w}</${tag}>`),
    fc.array(tie("inline"), { maxLength: 3 }).map((kids) => `<div translate="no">${kids.join(" ")}</div>`),
  ),
})).block;

const LETTER = /\p{L}/u;
const normalize = (s: string) => s.replace(/\s+/g, " ").trim();

function render(html: string): HTMLElement {
  document.body.innerHTML = html;
  return document.body;
}

/** Text nodes that should be translated, worked out from the markup alone. */
function translatableTextNodes(root: Node): Text[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const out: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!LETTER.test(n.textContent ?? "")) continue;
    let skipped = false;
    for (let el = n.parentElement; el && el !== root; el = el.parentElement) {
      if (isSkipped(el)) skipped = true;
    }
    if (!skipped) out.push(n as Text);
  }
  return out;
}

describe("collectSegments properties", () => {
  it("puts every translatable text node in exactly one segment and nothing else in any", async () => {
    await fc.assert(
      fc.property(markup, (html) => {
        const root = render(html);
        const segments = collectSegments(root, () => false);
        const owner = new Map<Node, number>();
        segments.forEach((s, i) => {
          const walker = document.createTreeWalker(s.parent, NodeFilter.SHOW_TEXT);
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            if (!s.nodes.some((m) => m === n || m.contains(n))) continue;
            expect(owner.has(n)).toBe(false);
            owner.set(n, i);
          }
        });
        for (const node of translatableTextNodes(root)) expect(owner.has(node)).toBe(true);
        for (const node of owner.keys()) {
          for (let el = node.parentElement; el && el !== root; el = el.parentElement) {
            expect(isSkipped(el)).toBe(false);
          }
        }
      }),
    );
  });

  it("builds each segment from contiguous siblings whose text matches its source", async () => {
    await fc.assert(
      fc.property(markup, (html) => {
        for (const s of collectSegments(render(html), () => false)) {
          expect(s.nodes.every((n) => n.parentNode === s.parent)).toBe(true);
          for (let i = 1; i < s.nodes.length; i++) {
            let n = s.nodes[i - 1]!.nextSibling;
            while (n && n.nodeType === Node.COMMENT_NODE) n = n.nextSibling;
            expect(n).toBe(s.nodes[i]);
          }
          expect(normalize(stripPlaceholders(s.source))).toBe(s.text);
          expect(LETTER.test(s.text)).toBe(true);
        }
      }),
    );
  });

  it("covers text the page adds beside segments already claimed", async () => {
    await fc.assert(
      fc.property(markup, fc.array(fc.boolean()), fc.nat(), fc.nat(), (html, claim, where, at) => {
        const root = render(html);
        const owned = new Set<Node>();
        collectSegments(root, () => false).forEach((s, i) => {
          if (claim[i]) s.nodes.forEach((n) => owned.add(n));
        });
        const parents = [root, ...root.querySelectorAll("*")];
        const parent = parents[where % parents.length]!;
        const added = document.createTextNode("Added");
        parent.insertBefore(added, parent.childNodes[at % (parent.childNodes.length + 1)] ?? null);

        const covered = new Set<Node>();
        for (const s of collectSegments(root, (n) => owned.has(n))) {
          for (const node of s.nodes) {
            const inner = document.createTreeWalker(node, NodeFilter.SHOW_ALL);
            for (let n: Node | null = node; n; n = inner.nextNode()) {
              expect(owned.has(n), "a segment takes in a claimed node").toBe(false);
              covered.add(n);
            }
          }
        }
        let insideClaim = false;
        for (let n: Node | null = added; n && n !== root; n = n.parentNode) insideClaim ||= owned.has(n);
        if (!insideClaim && translatableTextNodes(root).includes(added)) expect(covered.has(added)).toBe(true);
      }),
    );
  });

  it("finds nothing new once every segment is claimed", async () => {
    await fc.assert(
      fc.property(markup, (html) => {
        const root = render(html);
        const owned = new Set<Node>();
        for (const s of collectSegments(root, () => false)) s.nodes.forEach((n) => owned.add(n));
        expect(collectSegments(root, (n) => owned.has(n))).toEqual([]);
      }),
    );
  });
});

type Placeholder = { index: number; children: Token[] };

/** A placeholder tree over 0..count-1, with text only where the parser would keep it apart. */
const tokenTree = fc
  .tuple(fc.integer({ min: 0, max: 6 }), fc.array(fc.nat()), fc.array(fc.constantFrom("訳", "a b", "。")))
  .map(([count, picks, texts]) => {
    const root: Token[] = [];
    const nodes: Placeholder[] = [];
    for (let i = 0; i < count; i++) {
      const node: Placeholder = { index: i, children: [] };
      const pick = (picks[i] ?? 0) % (nodes.length + 1);
      (pick === 0 ? root : nodes[pick - 1]!.children).push(node);
      nodes.push(node);
    }
    let t = 0;
    const sprinkle = (list: Token[]): Token[] => {
      const out: Token[] = [];
      for (const token of list) {
        if (t < texts.length && (t + out.length) % 2 === 0) out.push(texts[t++]!);
        out.push(typeof token === "string" ? token : { ...token, children: sprinkle(token.children) });
      }
      if (t < texts.length) out.push(texts[t++]!);
      return out;
    };
    return { count, tree: sprinkle(root) };
  });

function serialize(tokens: Token[]): string {
  return tokens
    .map((t) => (typeof t === "string" ? t : `<x${t.index}>${serialize(t.children)}</x${t.index}>`))
    .join("");
}

describe("parseTranslation properties", () => {
  it("reads back any placeholder tree it is given", async () => {
    await fc.assert(
      fc.property(tokenTree, ({ count, tree }) => {
        expect(parseTranslation(serialize(tree), count)).toEqual(tree);
      }),
    );
  });

  it("rejects an otherwise valid tree in which a childless non-leaf comes back self-closing", async () => {
    const withChildless = tokenTree
      .filter(({ count }) => count > 0)
      .chain(({ count, tree }) => {
        const childless: number[] = [];
        const visit = (tokens: Token[]) => {
          for (const t of tokens) {
            if (typeof t === "string") continue;
            if (!t.children.some((c) => typeof c !== "string")) childless.push(t.index);
            visit(t.children);
          }
        };
        visit(tree);
        return fc.tuple(fc.constant(count), fc.constant(tree), fc.constantFrom(...childless));
      });
    const closeSelf = (tokens: Token[], target: number): string =>
      tokens
        .map((t) => {
          if (typeof t === "string") return t;
          if (t.index === target) return `<x${t.index}/>`;
          return `<x${t.index}>${closeSelf(t.children, target)}</x${t.index}>`;
        })
        .join("");
    await fc.assert(
      fc.property(withChildless, ([count, tree, target]) => {
        expect(parseTranslation(closeSelf(tree, target), count)).toBeNull();
        expect(parseTranslation(closeSelf(tree, target), count, (i) => i === target)).not.toBeNull();
      }),
    );
  });

  it("accepts only output that uses each placeholder once, keeps all text, nests nothing in a leaf, and pairs every non-leaf", async () => {
    const piece = fc.oneof(
      fc.constantFrom("訳", " ", "<"),
      fc.integer({ min: 0, max: 3 }).chain((i) => fc.constantFrom(`<x${i}>`, `</x${i}>`, `<x${i}/>`)),
    );
    await fc.assert(
      fc.property(
        fc.array(piece, { maxLength: 12 }).map((p) => p.join("")),
        fc.integer({ min: 0, max: 3 }),
        fc.array(fc.boolean(), { minLength: 4, maxLength: 4 }),
        (output, count, leaves) => {
          const tree = parseTranslation(output, count, (i) => leaves[i]!);
          if (!tree) return;
          const indices: number[] = [];
          const visit = (tokens: Token[], inLeaf: boolean) => {
            for (const t of tokens) {
              if (typeof t === "string") continue;
              expect(inLeaf).toBe(false);
              indices.push(t.index);
              visit(t.children, leaves[t.index]!);
            }
          };
          visit(tree, false);
          expect(indices.sort()).toEqual([...Array(count).keys()]);
          for (let i = 0; i < count; i++) if (!leaves[i]) expect(output).not.toContain(`<x${i}/>`);
          expect(stripPlaceholders(serialize(tree))).toBe(stripPlaceholders(output));
        },
      ),
    );
  });
});
