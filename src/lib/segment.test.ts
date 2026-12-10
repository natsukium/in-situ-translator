// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { Ownership } from "./dom";
import { blockAncestor, collectSegments, parseTranslation } from "./segment";

function render(html: string): HTMLElement {
  document.body.innerHTML = html;
  return document.body;
}

const notOwned = () => false;

describe("collectSegments", () => {
  it("turns each paragraph into one segment with inline elements as placeholders", () => {
    const root = render(
      `<p>Read the <a href="/g">installation <b>guide</b></a> first.</p><p>Second.</p>`,
    );
    const segments = collectSegments(root, notOwned);
    expect(segments.map((s) => s.source)).toEqual([
      "Read the <x0>installation <x1>guide</x1></x0> first.",
      "Second.",
    ]);
    expect(segments[0]!.text).toBe("Read the installation guide first.");
  });

  it("splits text around nested block elements", () => {
    const root = render(`<div>Intro text <ul><li>Item one</li></ul> trailing text</div>`);
    expect(collectSegments(root, notOwned).map((s) => s.source)).toEqual([
      "Intro text",
      "Item one",
      "trailing text",
    ]);
  });

  it("sends verbatim elements with their text and void elements as self-closing", () => {
    const root = render(`<p>Run <code>npm i</code> now.<br>Then <img alt="x"> wait.</p>`);
    expect(collectSegments(root, notOwned)[0]!.source).toBe(
      "Run <x0>npm i</x0> now.<x1/>Then <x2/> wait.",
    );
  });

  it("keeps inline SVG and MathML verbatim although their tag names are lowercase", () => {
    const root = render(`<p>Area <svg><text>A</text></svg> and <math><mi>x</mi></math> here</p>`);
    expect(collectSegments(root, notOwned).map((s) => s.source)).toEqual(["Area <x0>A</x0> and <x1>x</x1> here"]);
  });

  it("translates the shadow tree of an inline element that hosts one", () => {
    const root = render(`<p>Hello <span>light</span> world</p>`);
    root.querySelector("span")!.attachShadow({ mode: "open" }).innerHTML = "<b>Shadow</b> text";
    expect(collectSegments(root, notOwned).map((s) => s.source)).toEqual(["Hello", "light", "<x0>Shadow</x0> text", "world"]);
  });

  it("skips code blocks, notranslate regions and text without letters", () => {
    const root = render(
      `<pre>const x = 1;</pre><p class="notranslate">Brand</p><p translate="no">Name</p><p>12:34</p><p>ok</p>`,
    );
    expect(collectSegments(root, notOwned).map((s) => s.source)).toEqual(["ok"]);
  });

  it("skips editable regions, and everything when asked to start inside a skipped one", () => {
    const root = render(`<div contenteditable="true"><p>Draft</p></div><pre>code</pre><p>ok</p>`);
    expect(collectSegments(root, notOwned).map((s) => s.source)).toEqual(["ok"]);
    expect(collectSegments(root.querySelector("pre")!, notOwned)).toEqual([]);
  });

  it("collects nothing from a block whose ancestor is a notranslate region", () => {
    const root = render(
      `<div class="notranslate"><p id="a">Brand</p></div><div translate="no"><section><p id="b">Name</p></section></div><div translate="no"><x-card></x-card></div>`,
    );
    const shadow = root.querySelector("x-card")!.attachShadow({ mode: "open" });
    shadow.innerHTML = `<p>Inside</p>`;
    expect(collectSegments(root.querySelector("#a")!, notOwned)).toEqual([]);
    expect(collectSegments(root.querySelector("#b")!, notOwned)).toEqual([]);
    expect(collectSegments(shadow.querySelector("p")!, notOwned)).toEqual([]);
    expect(collectSegments(shadow, notOwned)).toEqual([]);
  });

  it("treats an inline element wrapping a block as a container", () => {
    const root = render(`<a href="#"><div>Card title</div><span>Card body</span></a>`);
    expect(collectSegments(root, notOwned).map((s) => s.source)).toEqual([
      "Card title",
      "Card body",
    ]);
  });

  it("sends a run that is a single wrapping element as that element's content", () => {
    const root = render(`<ul><li> <a href="/d"><b>Docs</b> home</a> </li></ul>`);
    const [segment] = collectSegments(root, notOwned);
    expect(segment!.source).toBe("<x0>Docs</x0> home");
    expect(segment!.parent).toBe(root.querySelector("a"));
  });

  it("splits a run into paragraphs at two or more consecutive line breaks, keeping single ones", () => {
    const root = render(
      `<font>First <a href="/a">one</a>.<br><br>Second<br>line.<br> <br>\n<br>Third.</font>`,
    );
    const segments = collectSegments(root, notOwned);
    expect(segments.map((s) => s.source)).toEqual(["First <x0>one</x0>.", "Second<x0/>line.", "Third."]);
    expect(segments.every((s) => s.nodes.every((n) => n.nodeName !== "BR" || s.source.includes("<x0/>")))).toBe(true);
  });

  it("splits at line breaks inside an inline element that has siblings, keeping that element", () => {
    const root = render(`<div>Header <span><b>First</b> one.<br><br>Second.</span> tail</div>`);
    const span = root.querySelector("span")!;
    const segments = collectSegments(root, notOwned);
    expect(segments.map((s) => s.source)).toEqual(["Header", "<x0>First</x0> one.", "Second.", "tail"]);
    expect(segments[1]!.parent).toBe(span);
    expect(segments[2]!.parent).toBe(span);
  });

  it("does not collect nodes that are already owned", () => {
    const root = render(`<p>One</p><p>Two</p>`);
    const owned = new Set<Node>([root.firstChild!.firstChild!]);
    expect(collectSegments(root, (n) => owned.has(n)).map((s) => s.source)).toEqual(["Two"]);
  });
});

describe("blockAncestor", () => {
  it("climbs out of inline elements to the block that holds the run", () => {
    const root = render(`<p>A <a><b>bold</b></a></p>`);
    expect(blockAncestor(root.querySelector("b")!.firstChild!)).toBe(root.querySelector("p"));
    expect(blockAncestor(root.querySelector("p")!)).toBe(root.querySelector("p"));
  });

  it("stops at a shadow root for text and inline elements at its top level", () => {
    const host = render(`<x-host></x-host>`).firstElementChild!;
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `direct <b>bold</b><p>inside <i>p</i></p>`;
    expect(blockAncestor(shadow.firstChild!)).toBe(shadow);
    expect(blockAncestor(shadow.querySelector("b")!.firstChild!)).toBe(shadow);
    expect(blockAncestor(shadow.querySelector("i")!)).toBe(shadow.querySelector("p"));
    expect(blockAncestor(shadow)).toBe(shadow);
  });
});

describe("placeholder-shaped page text", () => {
  it("sends no segment whose text holds a literal placeholder next to a real one", () => {
    const root = render(`<p>Type <code>&lt;x0/&gt;</code> or <br>here</p>`);
    expect(collectSegments(root, notOwned)).toEqual([]);
  });

  it("sends no segment whose literal placeholder is split across text nodes", () => {
    const root = render(`<p>Use <a href="/a">this</a></p>`);
    const p = root.querySelector("p")!;
    p.prepend(document.createTextNode("x0>"));
    p.prepend(document.createTextNode("Wrap <"));
    expect(collectSegments(root, notOwned)).toEqual([]);
  });
});

describe("parseTranslation", () => {
  it("accepts reordered and nested placeholders", () => {
    expect(parseTranslation("<x1>b</x1>と<x0><x2/>a</x0>", 3, (i) => i === 2)).toEqual([
      { index: 1, children: ["b"] },
      "と",
      { index: 0, children: [{ index: 2, children: [] }, "a"] },
    ]);
  });

  it.each([
    ["a missing placeholder", "<x0>a</x0>", 2],
    ["a duplicated placeholder", "<x0>a</x0><x0>b</x0>", 1],
    ["an unknown placeholder", "<x5>a</x5>", 1],
    ["crossed nesting", "<x0><x1>a</x0></x1>", 2],
    ["an unclosed placeholder", "<x0>a", 1],
  ])("rejects %s", (_, output, count) => {
    expect(parseTranslation(output, count)).toBeNull();
  });
});

describe("Ownership", () => {
  it("replaces text while keeping the original link element and restores the original", () => {
    const root = render(`<p>Read the <a href="/g">guide</a> first.</p>`);
    const link = root.querySelector("a")!;
    const [segment] = collectSegments(root, notOwned);
    const ownership = new Ownership();
    ownership.claim(segment!);

    expect(ownership.apply(segment!, "まず<x0>ガイド</x0>を読む。")).toBe("applied");
    expect(root.innerHTML).toBe(`<p>まず<a href="/g">ガイド</a>を読む。</p>`);
    expect(root.querySelector("a")).toBe(link);

    const applied = ownership.lookup(link.firstChild);
    expect(applied?.segment.text).toBe("Read the guide first.");

    ownership.restoreAll();
    expect(root.innerHTML).toBe(`<p>Read the <a href="/g">guide</a> first.</p>`);
    expect(ownership.isOwned(root.querySelector("p")!.firstChild!)).toBe(false);
  });

  it("leaves the original in place when placeholders are broken", () => {
    const root = render(`<p>Read the <a href="/g">guide</a>.</p>`);
    const [segment] = collectSegments(root, notOwned);
    expect(new Ownership().apply(segment!, "ガイドを<x0>読む")).toBe("invalid");
    expect(root.innerHTML).toBe(`<p>Read the <a href="/g">guide</a>.</p>`);
  });

  it("leaves the original in place when a link comes back self-closing, which would empty it", () => {
    const root = render(`<p>Read the <a href="/g">guide</a>.</p>`);
    const [segment] = collectSegments(root, notOwned);
    expect(new Ownership().apply(segment!, "<x0/>を読む。")).toBe("invalid");
    expect(root.innerHTML).toBe(`<p>Read the <a href="/g">guide</a>.</p>`);
  });

  it("restores the original when the translation lifts a nested element out of its parent", () => {
    const original = `<p>Read <a href="/g">the <b>guide</b></a>.</p>`;
    const root = render(original);
    const [segment] = collectSegments(root, notOwned);
    const ownership = new Ownership();
    expect(ownership.apply(segment!, "<x0>リンク</x0><x1>ガイド</x1>")).toBe("applied");
    expect(root.innerHTML).toBe(`<p><a href="/g">リンク</a><b>ガイド</b></p>`);
    ownership.restoreAll();
    expect(root.innerHTML).toBe(original);
  });

  it("keeps every element when the translation nests a sibling inside another", () => {
    const original = `<p><b>one</b> and <a href="/t">two</a></p>`;
    const root = render(original);
    const [segment] = collectSegments(root, notOwned);
    const ownership = new Ownership();
    expect(ownership.apply(segment!, "<x0>強調<x1>リンク</x1></x0>")).toBe("applied");
    expect(root.innerHTML).toBe(`<p><b>強調<a href="/t">リンク</a></b></p>`);
    ownership.restoreAll();
    expect(root.innerHTML).toBe(original);
  });

  it("keeps what the page rendered into a translated element when restoring", () => {
    const root = render(`<p>Read the <a href="/g">guide</a> first.</p>`);
    const [segment] = collectSegments(root, notOwned);
    const ownership = new Ownership();
    ownership.apply(segment!, "まず<x0>ガイド</x0>を読む。");
    root.querySelector("a")!.textContent = "updated";
    ownership.restoreAll();
    expect(root.innerHTML).toBe(`<p>Read the <a href="/g">updated</a> first.</p>`);
  });

  it("leaves a segment alone when the page inserted a node inside it before the translation arrived", () => {
    const root = render(`<p>Hello <a href="/w">world</a></p>`);
    const [segment] = collectSegments(root, notOwned);
    const p = root.querySelector("p")!;
    p.insertBefore(document.createElement("span"), p.querySelector("a"));
    expect(new Ownership().apply(segment!, "こんにちは<x0>世界</x0>")).toBe("changed");
  });

  it("translates a run that has a comment between its nodes", () => {
    const root = render(`<p>Hello <!-- c --><a href="/w">world</a></p>`);
    const [segment] = collectSegments(root, notOwned);
    expect(new Ownership().apply(segment!, "こんにちは<x0>世界</x0>")).toBe("applied");
  });

  it("keeps a node to restore from when the translation is empty", () => {
    const root = render(`<p>Hello</p>`);
    const [segment] = collectSegments(root, notOwned);
    const ownership = new Ownership();
    expect(ownership.apply(segment!, "")).toBe("applied");
    ownership.restoreAll();
    expect(root.innerHTML).toBe(`<p>Hello</p>`);
  });

  it("leaves a segment alone when the page changed it before the translation arrived", () => {
    const root = render(`<p>Hello world</p>`);
    const [segment] = collectSegments(root, notOwned);
    root.querySelector("p")!.firstChild!.textContent = "Changed";
    expect(new Ownership().apply(segment!, "こんにちは")).toBe("changed");
    expect(root.innerHTML).toBe(`<p>Changed</p>`);
  });
});

describe("rescanning after a translation", () => {
  it("does not re-collect a translated segment that lives inside a wrapping element", () => {
    const root = render(`<li><a href="/d">Docs</a></li>`);
    const ownership = new Ownership();
    const [segment] = collectSegments(root, ownership.isOwned);
    ownership.claim(segment!);
    ownership.apply(segment!, "ドキュメント");
    expect(collectSegments(root, ownership.isOwned)).toEqual([]);
  });
});
