# Design

How the extension is put together, the invariants each part keeps, and how it is tested.

## Process layout

```
content script (per frame)            background                                   model hosts
──────────────────────────            ──────────                                   ───────────
segment.ts   find blocks, serialise   port "translate"  one per page               ServerEngine ── HTTP ──> /v1/completions (plamo)
             inline markup as <xN>      │                                                                  /v1/chat/completions (chat)
dom.ts       apply / restore,           ▼                                          LocalEngine
             Ownership of nodes       Translator  route + fallback                   ├ Chrome: offscreen document ─┐
page.ts      queue, visibility,         ├ Limiter(server, N)                         └ Firefox: background page ───┴─> runtime.ts (wllama, WebGPU)
             mutations, port            ├ Limiter(local, L)
tooltip.ts   original text on hover     └ cache.ts  IndexedDB, LRU
picker.ts    element picker
```

Built with WXT (TypeScript), which targets Chrome (Manifest V3) and Firefox desktop and Android (Manifest V2, Firefox 140+ / Android 142+) from one codebase. Every network request and all inference happen outside the page: content scripts on HTTPS pages cannot fetch an `http://` server, and the model must outlive any one tab. Chrome's MV3 service worker is torn down when idle, so its model lives in an offscreen document; Firefox uses MV2 because its persistent background page holds the WebGPU model directly, and because MV2 grants host permissions at install, which Firefox for Android does not do for MV3. Android Firefox supports server translation only.

## Components

### Content script

- **segment.ts** splits a container into segments: runs of text and inline elements under one block ancestor. Two or more consecutive `<br>`s also end a segment, because pages without `<p>` separate paragraphs that way and would otherwise send a whole article as one request, larger than a model's context. Inline elements become numbered placeholders (`<x0>…</x0>`, `<x1/>`), so the model sees one string per block and can reorder markup to fit the target language. `parseTranslation` maps the output back to tokens, and `fitsShape` checks an output against the segment's placeholder shape.
- **dom.ts** applies a translation by rebuilding the segment's nodes from tokens, reusing the original elements, and restores the original exactly. Output whose placeholders do not fit is not applied. `Ownership` records which nodes the translator created, so observers ignore them.
- **page.ts** (`PageTranslator`) owns the request lifecycle in the page. It claims segments, requests visible ones from the viewport centre outwards, defers the rest to an IntersectionObserver, and rescans after mutations. When a framework updates a text node the translation took off the page, the segment is restored, which shows the new text, and translated again. Open shadow roots that exist when translation starts, and hosts added later with their root already attached, are traversed; shadow roots attached after translation starts are not discovered because no DOM mutation reports `attachShadow`. It talks to the background over one runtime port, and every browser dependency goes through an injectable `PageEnvironment`.
- **tooltip.ts** and **picker.ts** are UI around it. Pending and hovered text is marked with the CSS Custom Highlight API, so the page gets no wrapper elements or attributes.

### Background

- **background.ts** builds the engines from settings, answers the port protocol, and handles one-shot requests from the popup and options page (model status, download, starting a throughput measurement, clearing the cache). A measurement replies at once and reports progress and its result as broadcasts, so no message reply outlives a Chrome service worker.
- **translator.ts** (`Translator`) chooses an engine for each request. In `auto` mode it uses the server and, after an `EngineUnavailableError`, sends requests to the local engine for 30 s before trying the server again. Each engine has its own `Limiter`: the server one allows N concurrent requests, the local one allows L (`localConcurrency`, default 1) because all requests share a single GPU context. `L` must match the number of slots (`n_parallel`) the engine was loaded with, so the background applies the setting to the local host before raising the limiter; changing it with the engine loaded retires the engine, and the next translation loads a fresh one once the old one has finished its generations and exited, so two models never share the GPU. On Chrome the setting reaches the offscreen document with the next local request, so server-only use never starts the document. The context grows with the slots (4096 tokens each), because wllama shares one KV cache across them. Whether L > 1 is faster depends on the GPU, so the options page can measure throughput for 1, 2, 4 and 8 slots (`benchmarkLocal` in runtime.ts); translations wait while it runs. The runtime itself never starts more generations than the current engine has slots, because a translation the limiter admitted may wait out a measurement while the setting drops. It validates every answer and every cache hit against the segment's placeholder shape before caching or returning it.
- **engines/** implements `TranslationEngine { id(); translate(req, signal) }`. `ServerEngine` speaks HTTP. `LocalEngine` checks WebGPU and the downloaded model once, then forwards to a `LocalHost` (in-process or offscreen).
- **profiles.ts** holds the model profiles (see below).
- **settings.ts** keeps the settings in one `storage.sync` item, so every write replaces all of it. The popup and options page therefore send changes to the background, which applies them one at a time, each starting from the one before.
- **local/runtime.ts** wraps [wllama](https://github.com/ngxson/wllama) (llama.cpp on WebAssembly with WebGPU), which loads `plamo-3-translate-0.8b-Q4_0.gguf` at runtime and caches it in OPFS. It creates the engine lazily, gives up when loading takes longer than 60 s, and throws a crashed engine away, so the next request starts a new one. `nix/wllama` builds wllama from source with two patches: one passes prompt-cache and checkpoint load options through, the other uploads weights with at most 4 MiB in flight, because Firefox runs out of memory on discrete GPUs without Resizable BAR otherwise. WebGPU in the Wasm build relies on JSPI, which Firefox enables by default from 153.

## Request lifecycle

1. The page sends `{translate, id, text, shape, context}` on its port. `shape` is the segment's placeholder count and which of them are leaves; `context` is the page title.
2. The background calls `Translator.translate(req, signal, queueSignal, shape)`.
   - `signal` is aborted when the port closes. It cancels even a running generation, because nobody is left to read the result.
   - `queueSignal` is also aborted by `{cancel, id}`, which the page sends when a lazily requested segment scrolls out of range. It only withdraws a request that is still waiting for a limiter slot; work an engine has started is never thrown away.
3. The reply is `result`, `error` (the original text stays) or `cancelled` (the page requeues the segment and asks again when it is visible).
4. When a page goes into the back-forward cache, it disconnects its port itself (`suspend`), because Firefox keeps a cached page's port open and would otherwise hold the single local slot. On `pageshow`, the page sends its outstanding requests again (`resume`).

## Invariants

- Every claimed, untranslated segment has exactly one `Tracked` record. An element is observed for visibility exactly while it has lazy segments (page.ts, checked by the state-machine property test).
- Apply followed by restore yields the original DOM, whatever the model returns and however the page edited the segment in between (dom.property.test.ts).
- Only output that fits the placeholder shape is cached, served from the cache or applied. An empty answer, or one whose generation did not finish on its own, is never cached.
- The cache key changes whenever anything that affects the output changes.
- At most `localConcurrency` local generations run at a time (1 by default), and a closed or cached page releases its slot. The runtime also caps generations at the loaded engine's slot count.

## Model profiles

A **model profile** is everything that depends on how a model wants to be asked, kept apart from where it is served:

```ts
interface ModelProfile {
  /** With `version`, part of the cache key: bump it whenever the prompt or parsing changes. */
  id: string;
  version: number;
  request(req: TranslateRequest): CompletionRequest | ChatRequest;
  parse(output: string): string;
}
```

`ServerEngine` sends a completion request to `/v1/completions` and a chat request to `/v1/chat/completions`. The profile is chosen from the model id (`/plamo.*translate/i` → `plamo`, otherwise `chat`) and can be overridden in settings.

- **`plamo`** builds PFML3 (`pfml.ts`) and sends it raw to `/v1/completions` with `add_special_tokens: true` and `stop: ["<|plamo:tag|>", "<|plamo:bos|>"]`:
  `<|plamo:tag|>dataset<|plamo:msg|>translation<|plamo:tag|>input<|plamo:key|>lang<|plamo:val|>{src}<|plamo:msg|>{text}<|plamo:tag|>output<|plamo:key|>lang<|plamo:val|>{tgt}<|plamo:msg|>`
  Text that contains a PFML token (`<|plamo:`) is rejected rather than interpolated, because the server would parse it as prompt structure; the official chat template rejects such text for the same reason. The local engine uses this profile and nothing else.
  plamo-3-translate also ships a `chat_template.jinja` that renders the same PFML3 from chat messages plus `chat_template_kwargs`. That would work only on servers that pass the kwargs through, and the local engine needs the raw prompt anyway, so the profile keeps `/v1/completions`.
- **`chat`** sends a system prompt that names the language pair by display name (or asks for detection when the source is `auto`), says to return only the translation, and states the tag rules when the text has tags. Without tags the rules are left out: small models told about them wrapped short labels such as "Products" in invented `<x0>` tags, which was most of Qwen3-4B's failures on real pages. `parse` only trims. The prompt has no example sentence: small models translated a tagged example instead of the user's text, or copied its trailing `<x2/>`, and both models measured failed more often with one.
  Reasoning models must have their reasoning separated or turned off on the server. A leftover `<think>` block fails placeholder validation or shows up as visible text; it is never cut out heuristically, because the same characters can be page text.

An answer counts only if generation finished on its own. A `finish_reason` other than `stop` fails the request: `length` means the model hit `max_tokens`, and the answer is a valid-looking prefix.

### Page context

Each request carries the page title as context, whitespace-collapsed and capped at 200 characters, to steer terminology. `plamo` puts it in PFML's `context` field (a title holding a PFML token is left out rather than failing the request); `chat` names it in the system prompt and says not to translate it. Neighbouring paragraphs were rejected as context: they change with scrolling and mutations, which would defeat the cache, and they cost tokens on every request.

### Cache key

`SHA-256(JSON([engine id, source, target, context, text]))`, where the engine id is

- `["server", base URL, resolved model, profile id, profile version]` for the server. The base URL keeps its path, since gateways route by path on one origin, and model ids such as `default` are not unique across servers. The resolved model is the id the request was actually sent with, so an empty `model` setting keys by whatever the server listed first.
- `["local", model file, profile id, profile version]` for the local engine, which does not depend on server settings.

## Placeholder validation

Nothing guarantees that a model keeps the tags. **Output with invalid placeholders is not applied**: the segment keeps its original, the request is reported as an error, and the cache does not store it. Replacing the block with plain text was rejected because it keeps only the text the model kept: a dropped `<x0>link text</x0>` loses the link text as well as the link, and a dropped verbatim element (`<code>`, sent as `<x1>foo()</x1>` for context) loses the code.

Valid means that every placeholder `0..count-1` appears exactly once and nests correctly, and that every non-leaf element comes back paired. Leaves, meaning void elements (sent as `<xN/>`) and verbatim elements (sent paired, with their text for context), may come back in either form, because their content is never taken from the output.

Validation checks that each tag comes back once and well formed, not where it went. Two things are allowed on purpose:
- A tag may move to another parent. Word order across languages can pull a nested phrase out of its parent.
- An answer that leaves text untranslated or invents text is applied if its tags fit. Telling either apart from a correct translation needs knowledge of the target language, which the extension does not have. Choosing a model that translates faithfully is the user's part.

Page text that literally contains placeholder-shaped strings such as `<x0/>` is serialised unescaped. Validation cannot tell such text from a real placeholder, so a segment is never sent when its serialised text contains more placeholder-shaped strings than serialisation itself wrote. Comparing the serialised string, rather than each text node, also catches a literal split across adjacent text nodes. Escaping is left until such pages turn up in practice.

## Extension points for cloud APIs

The server engine targets **self-hosted** OpenAI-compatible servers (vLLM, llama.cpp server, Ollama, LM Studio): on the user's machine or LAN, with no credentials and no rate limits. It sends no `Authorization` header. Cloud APIs are not supported, but these seams are kept open for them:

- **Credentials.** Endpoint config is the only thing `ServerEngine` reads for transport. A key, stored in `storage.local` rather than `sync` and sent only over `https:`, would become a field there. The key and the rule that confines it must land together.
- **Failure kinds.** `ServerEngine` already classifies HTTP failures into "unavailable" (fall back) and "failed" (do not). Cloud adds `unauthorized` and `rate-limited`. Each needs a routing decision in `Translator` and a status channel to the popup, since a fallback is silent today.
- **Rate limits.** Retrying belongs in the server `Limiter` path, not in `ServerEngine`. A waiting request must give its slot back and stay withdrawable.
- **Cost.** Batching several segments per request matters once requests are billed. It changes the cancel and withdraw semantics that page.ts relies on, so it needs its own design.

## Out of scope

- Cloud APIs, beyond keeping the seams above open.
- Several endpoints in a fallback chain. The chain stays server → local PLaMo.
- Streaming partial translations into the page.
- Other models in the browser. The in-browser fallback stays plamo-3-translate 0.8B: it is small enough to download, is verified on WebGPU in both browsers, and needs no prompt engineering.

## Development and testing

```sh
pnpm dev              # Chrome with hot reload
pnpm dev:firefox      # Firefox with hot reload
pnpm typecheck
pnpm test             # unit and property tests on happy-dom
pnpm test:browser     # DOM property tests in Chromium, Firefox and WebKit
pnpm test:e2e         # the built extension in Chromium against a fake server
                      # (with the model cached, also the in-browser model)
pnpm test:e2e:firefox # the same in Firefox over WebDriver; with the model cached, opens a window for WebGPU
pnpm fetch:model      # downloads the in-browser model once into .cache/models for the tests above
                      # (or set PLAMO_GGUF=<path to the GGUF>)
pnpm test:e2e:android # Firefox for Android in an emulator; run it in `nix develop .#android`
                      # (Android SDK, unfree), which boots a headless emulator if none is attached
                      # and leaves it running; stop it with `adb emu kill`
pnpm test:mutation    # StrykerJS over the unit tests; report in reports/mutation
```

- **Property tests (`*.property.test.ts`)**: fast-check properties specify segment coverage and contiguity, placeholder parsing, apply/restore identity under arbitrary valid or malformed output and page edits, limiter scheduling, translator routing against a reference model, cache-key injectivity, and a state-machine test of the page translator with a fake port, visibility observer and timer. `pnpm test:browser` runs the DOM properties in headless Chromium, Firefox and WebKit from the Nix dev shell. Set `FC_NUM_RUNS=5000` before either command to run deeper.
- **Chromium E2E (`pnpm test:e2e`)**: builds the extension and drives it in headless Chromium with Playwright against a fake OpenAI-compatible server that also serves the test pages. Covers in-place translation and exact restore, dynamically added content (shadow roots included), settings changes, viewport-centred ordering, withdrawal of requests scrolled past, live DOM node count on an infinite-scroll feed, and (when the model is cached) in-browser WebGPU inference and fallback.
- **Firefox E2E (`pnpm test:e2e:firefox`)**: covers the MV2 background page, the back-forward cache (whose ports Firefox keeps open), and the in-browser model running in the background page itself. Playwright's Firefox cannot load extensions, so these tests drive the source-built Firefox from the dev shell through geckodriver, install the extension as a temporary add-on, and call extension APIs from its options page. WebDriver cannot intercept requests either, so `--mode e2e` (`.env.e2e`) downloads the model from a local server.
- **Android E2E (`pnpm test:e2e:android`)**: runs in `nix develop .#android`, which provides the Android SDK, an Android 15 system image and the Firefox for Android APK fixed by hash. `e2e/android/emulator.ts` boots a headless emulator from an AVD under `.cache/android` unless a device is attached, and installs that APK; outside the shell, or with no device, the tests skip. The tests drive the app through geckodriver (`adb reverse` reaches the fake server), read native UI and web content with `uiautomator`, and tap translated text with `adb shell input tap` at coordinates computed from the element's box, device pixel ratio and web view position.
- **Mutation testing (`pnpm test:mutation`)**: runs StrykerJS on the modules covered by unit tests using the happy-dom project. Surviving mutants that remain are mostly equivalent (ids, highlight ranges, optimisations such as skipping rescans inside owned nodes), happy-dom gaps covered by `pnpm test:browser`, the IndexedDB cache, and the selection and pick paths.
