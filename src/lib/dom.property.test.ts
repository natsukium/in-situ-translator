// @vitest-environment happy-dom
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { Ownership } from "./dom";
import { collectSegments, fitsShape, isLeafElement, parseTranslation, shapeOf, type Token } from "./segment";

type Inline = { text: string } | { tag: string; children: Inline[] };

const word = fc.stringMatching(/^[A-Za-z]{1,6}( [A-Za-z]{1,6})?$/);
const space = fc.constantFrom("", " ", "  ");

const inline: fc.Arbitrary<Inline> = fc.letrec<{ node: Inline }>((tie) => ({
  node: fc.oneof(
    { depthSize: "small", withCrossShrink: true },
    word.map((text) => ({ text })),
    fc.record({
      tag: fc.constantFrom("a", "b", "em", "span"),
      children: fc.array(tie("node"), { maxLength: 3 }),
    }),
    fc.record({ tag: fc.constantFrom("code", "kbd"), children: word.map((text) => [{ text }]) }),
    fc.record({ tag: fc.constantFrom("br", "img"), children: fc.constant<Inline[]>([]) }),
  ),
})).node;

function html(nodes: Inline[]): string {
  return nodes
    .map((n) => {
      if ("text" in n) return n.text;
      if (n.tag === "br" || n.tag === "img") return `<${n.tag}>`;
      const attr = n.tag === "a" ? ` href="/x"` : "";
      return `<${n.tag}${attr}>${html(n.children)}</${n.tag}>`;
    })
    .join(" ");
}

/**
 * A paragraph that always holds a letter and never two line breaks in a row, so it
 * always yields one segment.
 */
const paragraph = fc
  .tuple(word, fc.array(inline, { maxLength: 5 }), space)
  .map(([lead, rest, tail]) => `<p>${lead} ${html(rest)}${tail}</p>`)
  .filter((source) => !/<br>\s*<br>/.test(source));

/**
 * Any model output that parseTranslation accepts for `count` placeholders: every index
 * exactly once, in any order and nested anywhere but inside a leaf, with text anywhere,
 * and self-closing only for leaves.
 */
function validOutput(leaves: boolean[]): fc.Arbitrary<string> {
  const count = leaves.length;
  return fc
    .tuple(
      fc.shuffledSubarray([...Array(count).keys()], { minLength: count, maxLength: count }),
      fc.array(fc.nat(), { minLength: count, maxLength: count }),
      fc.array(fc.constantFrom("", "訳", "テキスト "), { minLength: 2 * count + 1, maxLength: 2 * count + 1 }),
      fc.array(fc.boolean(), { minLength: count, maxLength: count }),
    )
    .map(([order, parentPicks, texts, selfClosing]) => {
      type T = { index: number; children: T[] };
      const root: T[] = [];
      const containers: T[] = [];
      order.forEach((index, i) => {
        const node: T = { index, children: [] };
        const pick = parentPicks[i]! % (containers.length + 1);
        (pick === 0 ? root : containers[pick - 1]!.children).push(node);
        if (!leaves[index]) containers.push(node);
      });
      let t = 0;
      const text = () => texts[t++ % texts.length]!;
      const emit = (nodes: T[]): string =>
        nodes
          .map((n) =>
            leaves[n.index] && selfClosing[n.index]
              ? `${text()}<x${n.index}/>`
              : `${text()}<x${n.index}>${emit(n.children)}${text()}</x${n.index}>`,
          )
          .join("") + text();
      return emit(root);
    });
}

function setup(source: string) {
  document.body.innerHTML = source;
  const original = document.body.innerHTML;
  const segments = collectSegments(document.body, () => false);
  return { original, segments };
}

describe("Ownership properties", () => {
  it("restores the exact original after any valid translation, and loses no element meanwhile", async () => {
    await fc.assert(
      fc.property(
        paragraph.chain((source) => {
          const { segments } = setup(source);
          return fc.tuple(fc.constant(source), validOutput(segments[0]!.elements.map(isLeafElement)));
        }),
        ([source, output]) => {
          const { original, segments } = setup(source);
          const [segment] = segments;
          const ownership = new Ownership();
          expect(ownership.apply(segment!, output)).toBe("applied");
          for (const el of segment!.elements) expect(document.body.contains(el)).toBe(true);
          ownership.restoreAll();
          expect(document.body.innerHTML).toBe(original);
        },
      ),
    );
  });

  it("applies arbitrary output only when its placeholders fit, and otherwise leaves the page untouched", async () => {
    const junk = fc
      .array(fc.oneof(fc.string(), fc.constantFrom("<x0>", "</x0>", "<x0/>", "<x1/>", "<x1>", "<x2>", "</x1>", "</x2>", "<x9>")))
      .map((parts) => parts.join(""));
    await fc.assert(
      fc.property(paragraph, junk, (source, output) => {
        const { original, segments } = setup(source);
        const segment = segments[0]!;
        const ownership = new Ownership();
        const outcome = ownership.apply(segment, output);
        expect(outcome).toBe(fitsShape(output, shapeOf(segment)) ? "applied" : "invalid");
        if (outcome === "invalid") expect(document.body.innerHTML).toBe(original);
        for (const el of segment.elements) expect(document.body.contains(el)).toBe(true);
        ownership.restoreAll();
        expect(document.body.innerHTML).toBe(original);
      }),
    );
  });

  it("accepts the serialised source of any segment returned unchanged", async () => {
    await fc.assert(
      fc.property(paragraph, (source) => {
        const { segments } = setup(source);
        for (const s of segments) expect(fitsShape(s.source, shapeOf(s))).toBe(true);
      }),
    );
  });

  it("sends no segment whose text holds placeholder-shaped literals, wherever they sit", async () => {
    const literal = fc
      .tuple(fc.nat({ max: 9 }), fc.constantFrom("<x#>", "</x#>", "<x#/>"))
      .map(([i, form]) => form.replace("#", String(i)));
    await fc.assert(
      fc.property(paragraph, literal, fc.nat(), fc.nat({ max: 3 }), (source, text, at, cut) => {
        document.body.innerHTML = source;
        const p = document.body.querySelector("p")!;
        const ref = p.childNodes[at % (p.childNodes.length + 1)] ?? null;
        // Split in two text nodes, so only the joined run shows the literal.
        const k = Math.min(cut, text.length);
        p.insertBefore(document.createTextNode(text.slice(0, k)), ref);
        p.insertBefore(document.createTextNode(text.slice(k)), ref);
        expect(collectSegments(document.body, () => false)).toEqual([]);
      }),
    );
  });

  it("never touches a segment the page changed while it was pending, at any depth", async () => {
    const kinds = ["insert", "edit", "remove", "swap", "insertInside"] as const;
    await fc.assert(
      fc.property(paragraph, fc.nat(), fc.constantFrom(...kinds), (source, at, kind) => {
        const { segments } = setup(source);
        const segment = segments[0]!;
        const node = segment.nodes[at % segment.nodes.length]!;
        const containers = segment.elements.filter((el) => !isLeafElement(el));
        const nested = segment.elements[at % (segment.elements.length || 1)];
        const container = containers[at % (containers.length || 1)];
        if ((kind === "swap" && !nested) || (kind === "insertInside" && !container)) return;
        if (kind === "insert" && node === segment.nodes[segment.nodes.length - 1]) return;
        // A void element has no content to lose.
        if (kind === "edit" && (node.nodeName === "BR" || node.nodeName === "IMG")) return;

        if (kind === "insert") node.parentNode!.insertBefore(document.createElement("i"), node.nextSibling);
        else if (kind === "edit") node.textContent = `${node.textContent}Z`;
        else if (kind === "remove") node.parentNode!.removeChild(node);
        else if (kind === "swap") {
          const replacement = document.createElement("em");
          replacement.append(...nested!.childNodes);
          nested!.replaceWith(replacement);
        } else container!.append(document.createElement("i"));

        const before = document.body.innerHTML;
        expect(new Ownership().apply(segment, "訳")).toBe("changed");
        expect(document.body.innerHTML).toBe(before);
      }),
    );
  });
});

/** What a page should read after `output` is applied: placeholders keep leaf content. */
function expectedText(tokens: Token[], elements: Element[]): string {
  return tokens
    .map((t) => {
      if (typeof t === "string") return t;
      const el = elements[t.index]!;
      return isLeafElement(el) ? (el.textContent ?? "") : expectedText(t.children, elements);
    })
    .join("");
}

describe("Ownership across several segments", () => {
  const page = fc.array(paragraph, { minLength: 1, maxLength: 4 }).map((ps) => ps.join(""));

  it("restores the exact page after applying and restoring any subset in any order", async () => {
    await fc.assert(
      fc.property(
        page.chain((source) => {
          const { segments } = setup(source);
          return fc.tuple(
            fc.constant(source),
            fc.tuple(...segments.map((s) => validOutput(s.elements.map(isLeafElement)))),
            fc.shuffledSubarray([...segments.keys()]),
            fc.shuffledSubarray([...segments.keys()]),
          );
        }),
        ([source, outputs, applyOrder, restoreFirst]) => {
          const { original, segments } = setup(source);
          const ownership = new Ownership();
          for (const i of applyOrder) {
            const segment = segments[i]!;
            const tokens = parseTranslation(outputs[i]!, segment.elements.length, (k) =>
              isLeafElement(segment.elements[k]!),
            )!;
            const text = expectedText(tokens, segment.elements);
            expect(ownership.apply(segment, outputs[i]!)).toBe("applied");
            const applied = ownership.lookup(segment.parent.firstChild)!;
            expect(applied.segment).toBe(segment);
            expect(applied.translated.map((n) => n.textContent).join("")).toBe(text);
            for (const node of applied.translated) expect(ownership.lookup(node)?.segment).toBe(segment);
          }
          for (const i of restoreFirst) {
            const applied = ownership.lookup(segments[i]!.parent.firstChild);
            if (applied && applied.segment === segments[i]) ownership.restore(applied);
          }
          ownership.restoreAll();
          expect(document.body.innerHTML).toBe(original);
          expect(ownership.size).toBe(0);
        },
      ),
    );
  });
});

describe("Ownership when the page removes translated nodes", () => {
  it("restores the original minus exactly the elements the page removed", async () => {
    await fc.assert(
      fc.property(
        paragraph.chain((source) => {
          const { segments } = setup(source);
          return fc.tuple(fc.constant(source), validOutput(segments[0]!.elements.map(isLeafElement)), fc.array(fc.boolean(), { minLength: 30, maxLength: 30 }));
        }),
        ([source, output, removeMask]) => {
          // Tag elements so the expected page can be computed on an independent copy.
          document.body.innerHTML = source;
          document.body.querySelectorAll("*").forEach((el, i) => el.setAttribute("data-k", String(i)));
          const original = document.body.innerHTML;
          const [segment] = collectSegments(document.body, () => false);
          const ownership = new Ownership();
          ownership.apply(segment!, output);
          const applied = ownership.lookup(segment!.parent.firstChild ?? segment!.parent)!;

          const removed = applied.translated.filter((_, i) => removeMask[i % removeMask.length]);
          removed.forEach((n) => n.parentNode?.removeChild(n));
          const removedKeys = removed.filter((n): n is Element => n instanceof Element).map((el) => el.getAttribute("data-k"));
          ownership.restoreAll();

          const expected = document.createElement("div");
          expected.innerHTML = original;
          for (const key of removedKeys) expected.querySelector(`[data-k="${key}"]`)?.remove();
          if (removed.length < applied.translated.length) expect(document.body.innerHTML).toBe(expected.innerHTML);
        },
      ),
    );
  });
});
