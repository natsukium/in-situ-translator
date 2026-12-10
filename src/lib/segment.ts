const INLINE_TAGS = new Set([
  "A", "ABBR", "B", "BDI", "BDO", "BR", "CITE", "CODE", "DATA", "DEL", "DFN", "EM", "FONT",
  "I", "IMG", "INS", "KBD", "LABEL", "MARK", "Q", "RUBY", "RT", "RP", "S", "SAMP", "SMALL",
  "SPAN", "STRIKE", "STRONG", "SUB", "SUP", "TIME", "TT", "U", "VAR", "WBR", "SVG",
  "MATH", "BIG",
]);

/** Inline elements whose content must survive verbatim; the model sees their text for context only. */
const VERBATIM_TAGS = new Set(["CODE", "KBD", "SAMP", "VAR", "MATH", "SVG", "RUBY"]);

const VOID_TAGS = new Set(["BR", "IMG", "WBR"]);

const SKIP_TAGS = new Set([
  "SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "TEXTAREA", "INPUT", "SELECT", "OPTION",
  "PRE", "IFRAME", "OBJECT", "CANVAS", "VIDEO", "AUDIO", "HEAD", "TITLE", "META", "LINK",
]);

export interface Segment {
  parent: Container;
  /** Contiguous sibling nodes under `parent` that form one translation unit. */
  nodes: Node[];
  /** Text sent to the model, with inline elements replaced by `<xN>` placeholders. */
  source: string;
  /** Plain source text, shown as the original on hover. */
  text: string;
  /** Inline elements referenced by placeholder index. */
  elements: Element[];
}

export function isSkipped(el: Element): boolean {
  if (SKIP_TAGS.has(el.tagName.toUpperCase())) return true;
  if (el.getAttribute("translate") === "no") return true;
  if (el.classList.contains("notranslate")) return true;
  if ((el as HTMLElement).isContentEditable) return true;
  return false;
}

/** Inline elements whose content is kept as it is, shadow trees under them included. */
export function isVerbatim(el: Element): boolean {
  return VERBATIM_TAGS.has(el.tagName.toUpperCase());
}

function isInlineElement(el: Element): boolean {
  if (!INLINE_TAGS.has(el.tagName.toUpperCase())) return false;
  if (isVerbatim(el)) return true;
  // What it renders is its shadow tree, which a run never looks into.
  if (el.shadowRoot) return false;
  if (splitAtParagraphBreaks(Array.from(el.childNodes).filter(isContent)).length > 1) return false;
  for (const child of el.children) {
    if (isSkipped(child) || !isInlineElement(child)) return false;
  }
  return true;
}

/** Something that holds segments: an element, or an open shadow root holding text directly. */
export type Container = Element | ShadowRoot;

/** Checked by node type: `instanceof` fails across the content-script boundary in Firefox. */
export function isShadowRoot(node: Node | null): node is ShadowRoot {
  return node?.nodeType === Node.DOCUMENT_FRAGMENT_NODE && "host" in node;
}

/** The element whose visibility stands for `container`. */
export function containerElement(container: Container): Element {
  return isShadowRoot(container) ? container.host : container;
}

/** Nearest ancestor-or-self container that can hold a whole segment. */
export function blockAncestor(node: Node): Container | null {
  if (isShadowRoot(node)) return node;
  let el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  if (!el) return isShadowRoot(node.parentNode) ? node.parentNode : null;
  while (el.parentElement && INLINE_TAGS.has(el.tagName.toUpperCase())) el = el.parentElement;
  // Inline content at the top of a shadow tree runs together with the root's own text.
  if (!el.parentElement && isShadowRoot(el.parentNode) && INLINE_TAGS.has(el.tagName.toUpperCase())) {
    return el.parentNode;
  }
  return el;
}

const LETTER = /\p{L}/u;

export function collectSegments(root: Container, isOwned: (node: Node) => boolean): Segment[] {
  const segments: Segment[] = [];
  if (!withinSkipped(root)) visitBlock(root, isOwned, segments);
  return segments;
}

function withinSkipped(root: Container): boolean {
  for (let node: Node | null = containerElement(root); node; node = node.parentNode) {
    if (isShadowRoot(node)) node = node.host;
    if (node.nodeType !== Node.ELEMENT_NODE) return false;
    if (isSkipped(node as Element)) return true;
  }
  return false;
}

function visitBlock(block: Container, isOwned: (node: Node) => boolean, out: Segment[]): void {
  let run: Node[] = [];
  const flush = () => {
    makeSegments(block, run, out);
    run = [];
  };
  for (const child of Array.from(block.childNodes)) {
    if (isOwned(child)) {
      flush();
      continue;
    }
    if (child.nodeType === Node.TEXT_NODE) {
      run.push(child);
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      const el = child as Element;
      if (isSkipped(el)) {
        flush();
      } else if (isInlineElement(el) && !holdsOwned(el, isOwned)) {
        run.push(el);
      } else {
        flush();
        visitBlock(el, isOwned, out);
      }
    }
  }
  flush();
  const shadow = isShadowRoot(block) ? null : block.shadowRoot;
  if (shadow) visitBlock(shadow, isOwned, out);
}

/**
 * Whether part of `el` already belongs to a segment. Such an element cannot join a run:
 * the new segment would overlap the claimed one, so what the page added around the
 * claimed part gets segments of its own.
 */
function holdsOwned(el: Element, isOwned: (node: Node) => boolean): boolean {
  const walker = el.ownerDocument.createTreeWalker(el);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (isOwned(n)) return true;
  return false;
}

function trimBlank(nodes: Node[]): Node[] {
  let start = 0;
  let end = nodes.length;
  while (start < end && isBlankText(nodes[start]!)) start++;
  while (end > start && isBlankText(nodes[end - 1]!)) end--;
  return nodes.slice(start, end);
}

function makeSegments(parent: Container, nodes: Node[], out: Segment[]): void {
  let trimmed = trimBlank(nodes);
  // A run that is one wrapping element (`<li><a>Docs</a></li>`) is sent as its content,
  // sparing the model a placeholder that carries no information.
  for (;;) {
    const only = trimmed.length === 1 ? trimmed[0]! : undefined;
    if (!only || only.nodeType !== Node.ELEMENT_NODE) break;
    const tag = (only as Element).tagName.toUpperCase();
    if (VOID_TAGS.has(tag) || VERBATIM_TAGS.has(tag)) break;
    parent = only as Element;
    trimmed = trimBlank(Array.from(parent.childNodes).filter(isContent));
  }
  const paragraphs = splitAtParagraphBreaks(trimmed);
  if (paragraphs.length > 1) {
    for (const paragraph of paragraphs) makeSegments(parent, paragraph, out);
    return;
  }
  if (trimmed.length === 0) return;

  const elements: Element[] = [];
  const source = serializeRun(trimmed, elements);
  // Placeholder-shaped page text cannot be told from a real placeholder once the model
  // has answered: a dropped real one and a kept literal would look like a valid answer.
  const written = elements.reduce((n, el) => n + (VOID_TAGS.has(el.tagName.toUpperCase()) ? 1 : 2), 0);
  if ((source.match(PLACEHOLDER) ?? []).length !== written) return;
  const text = trimmed.map((n) => n.textContent ?? "").join("").replace(/\s+/g, " ").trim();
  if (!LETTER.test(text)) return;
  out.push({ parent, nodes: trimmed, source, text, elements });
}

function isBreak(node: Node): boolean {
  // A <br> holding children, which only a script can make, stays in its segment so they stay covered.
  return node.nodeType === Node.ELEMENT_NODE && (node as Element).tagName.toUpperCase() === "BR" && !node.hasChildNodes();
}

/**
 * Splits a run at two or more consecutive `<br>`s, which pages without `<p>` use between
 * paragraphs: such a page would otherwise be one segment larger than a model's context.
 * The breaks themselves belong to no segment.
 */
function splitAtParagraphBreaks(nodes: Node[]): Node[][] {
  const paragraphs: Node[][] = [];
  let start = 0;
  for (let i = 0; i < nodes.length; i++) {
    if (!isBreak(nodes[i]!)) continue;
    let j = i + 1;
    let breaks = 1;
    for (; j < nodes.length && (isBreak(nodes[j]!) || isBlankText(nodes[j]!)); j++) {
      if (isBreak(nodes[j]!)) breaks++;
    }
    if (breaks < 2) continue;
    paragraphs.push(nodes.slice(start, i));
    start = j;
    i = j - 1;
  }
  paragraphs.push(nodes.slice(start));
  return paragraphs;
}

/** The placeholder source of a run, collecting its inline elements into `elements`. */
export function serializeRun(nodes: Node[], elements: Element[]): string {
  return serializeNodes(nodes, elements).replace(/\s+/g, " ").trim();
}

/** Text and elements; comments and the like are never part of a segment. */
function isContent(node: Node): boolean {
  return node.nodeType === Node.TEXT_NODE || node.nodeType === Node.ELEMENT_NODE;
}

function isBlankText(node: Node): boolean {
  return node.nodeType === Node.TEXT_NODE && !(node.textContent ?? "").trim();
}

function serializeNodes(nodes: Iterable<Node>, elements: Element[]): string {
  let out = "";
  for (const node of nodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.textContent ?? "";
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element;
      if (isSkipped(el)) continue;
      const i = elements.push(el) - 1;
      const tag = el.tagName.toUpperCase();
      if (VOID_TAGS.has(tag)) {
        out += `<x${i}/>`;
      } else if (VERBATIM_TAGS.has(tag)) {
        out += `<x${i}>${el.textContent ?? ""}</x${i}>`;
      } else {
        out += `<x${i}>${serializeNodes(el.childNodes, elements)}</x${i}>`;
      }
    }
  }
  return out;
}

export type Token = string | { index: number; children: Token[] };

/** What an answer must contain: placeholders `0..count-1`, of which `leaves` keep their own content. */
export interface PlaceholderShape {
  count: number;
  leaves: number[];
}

export function shapeOf(segment: Segment): PlaceholderShape {
  return {
    count: segment.elements.length,
    leaves: segment.elements.flatMap((el, i) => (isLeafElement(el) ? [i] : [])),
  };
}

export const PLACEHOLDER_MISFIT = "the translation's placeholders do not fit the source";

export function fitsShape(output: string, { count, leaves }: PlaceholderShape): boolean {
  const leafSet = new Set(leaves);
  return parseTranslation(output, count, (i) => leafSet.has(i)) !== null;
}

const PLACEHOLDER = /<(\/?)x(\d+)(\/?)>/g;

/**
 * Parses model output into a placeholder tree. Returns null unless every placeholder
 * in `0..count-1` appears exactly once and nesting is well-formed, because a dropped
 * or duplicated element cannot be mapped back onto the page safely. A placeholder
 * nested inside a leaf (`isLeaf`) is rejected too, since leaves keep their own content
 * and the nested element would have nowhere to go, and so is a self-closing non-leaf,
 * which would empty the element.
 */
export function parseTranslation(
  output: string,
  count: number,
  isLeaf: (index: number) => boolean = () => false,
): Token[] | null {
  const root: Token[] = [];
  const stack: { index: number; children: Token[] }[] = [];
  const seen = new Set<number>();
  let last = 0;
  const current = () => (stack.length ? stack[stack.length - 1]!.children : root);

  for (const match of output.matchAll(PLACEHOLDER)) {
    const [whole, closing, digits, selfClosing] = match;
    const index = Number(digits);
    if (match.index > last) current().push(output.slice(last, match.index));
    last = match.index + whole.length;
    if (index >= count) return null;

    if (closing) {
      const top = stack.pop();
      if (!top || top.index !== index) return null;
    } else {
      if (seen.has(index)) return null;
      if (selfClosing && !isLeaf(index)) return null;
      if (stack.length && isLeaf(stack[stack.length - 1]!.index)) return null;
      seen.add(index);
      const token = { index, children: [] as Token[] };
      current().push(token);
      if (!selfClosing) stack.push(token);
    }
  }
  if (stack.length) return null;
  if (last < output.length) current().push(output.slice(last));
  if (seen.size !== count) return null;
  return root;
}

/** Inline elements whose content the translation never replaces. */
export function isLeafElement(el: Element): boolean {
  const tag = el.tagName.toUpperCase();
  return VOID_TAGS.has(tag) || VERBATIM_TAGS.has(tag);
}

/**
 * Builds translated nodes, reusing the original inline elements so that event
 * listeners and framework references on them survive the translation.
 */
export function buildNodes(tokens: Token[], segment: Segment, doc: Document): Node[] {
  return tokens.map((token) => {
    if (typeof token === "string") return doc.createTextNode(token);
    const el = segment.elements[token.index]!;
    if (!isLeafElement(el)) {
      el.replaceChildren(...buildNodes(token.children, segment, doc));
    }
    return el;
  });
}
