# In Situ Translator

Browser extension that translates web pages in place, preserving layout, links, and inline markup, without sending page text to any cloud translation service. Translation runs either in the browser, with [PLaMo 3 Translate 0.8B](https://huggingface.co/pfnet/plamo-3-translate-0.8b) on WebGPU via a patched [wllama](https://github.com/ngxson/wllama) build, or on a self-hosted OpenAI-compatible server, with automatic fallback to the in-browser model when the server is unreachable. Once the model is downloaded, in-browser translation works offline. No account or API key is required, and there is no telemetry; see [PRIVACY.md](PRIVACY.md).

Built with [WXT](https://wxt.dev/) and TypeScript from a single codebase targeting Chrome (MV3), Firefox desktop (MV2, 140+), and Firefox for Android (MV2, 142+, server-only).

## Install

- Chrome: [Chrome Web Store](https://chromewebstore.google.com/detail/in-situ-translator/hjcilhlnnliiphegbdjiecgepheabjgm)
- Firefox desktop and Firefox for Android: [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/in-situ-translator/)

The popup, settings page, and context menu are available in English and Japanese, following the browser's language.

## Architecture

See [docs/design.md](docs/design.md) for the process layout, module invariants, request lifecycle, placeholder validation rules, model profiles, and test strategy.

```text
src/
  entrypoints/   background, content script, popup, options, Chrome offscreen host
  lib/           segmentation, DOM apply/restore, page queue, routing, limiter, cache, engines, profiles
nix/
  wllama/        source build and patches for the WebAssembly + WebGPU runtime
  android.nix    Android SDK, emulator, and Fenix APK for Android E2E tests
e2e/             Chromium, Firefox (WebDriver), and Android (emulator) E2E suites
store/           Chrome Web Store & AMO listing copy, icons, screenshot generator, review notes
```

## Development setup

The in-browser runtime (`wllama.wasm`) is built from source with patches in `nix/wllama/`, so development requires [Nix](https://nixos.org/) with flakes enabled.

```sh
nix develop        # builds wllama from source on first run and links .wllama
pnpm install
```

### Build and run

```sh
pnpm dev                # Chrome with hot reload
pnpm dev:firefox        # Firefox with hot reload
pnpm build              # .output/chrome-mv3 (load unpacked at chrome://extensions)
pnpm build:firefox      # .output/firefox-mv2 (load temporary add-on at about:debugging)
pnpm zip                # package for Chrome Web Store
pnpm zip:firefox        # package + source archive for AMO / Firefox for Android
```

### Testing and verification

```sh
pnpm typecheck          # TypeScript check
pnpm test               # unit and fast-check property tests (happy-dom)
pnpm test:browser       # DOM property tests in Chromium, Firefox, and WebKit
pnpm fetch:model        # download the local GGUF model once into .cache/models (or set PLAMO_GGUF)
pnpm test:e2e           # Chromium E2E against a fake server (+ local WebGPU if model is cached)
pnpm test:e2e:firefox   # Firefox E2E over WebDriver (+ local WebGPU if model is cached)
pnpm test:e2e:android   # Firefox for Android E2E; run inside `nix develop .#android`
pnpm test:mutation      # StrykerJS mutation tests (report in reports/mutation)
```

### Store assets

```sh
pnpm icons              # regenerate extension and store icons from store/*.svg
pnpm store:screenshots  # regenerate store/screenshots/*.png (requires pnpm fetch:model)
```

### Releasing

Development happens on [git.natsukium.com](https://git.natsukium.com/natsukium/in-situ-translator), which push-mirrors to [GitHub](https://github.com/natsukium/in-situ-translator) for issues. Forgejo Actions runs `.forgejo/workflows/ci.yml` on every push and pull request.

To release, bump `version` in `package.json` and push a matching `v<version>` tag. `.forgejo/workflows/release.yml` reruns CI on the tag, attaches the Chrome, Firefox, and source zips to a Forgejo release, and submits them to the Chrome Web Store and AMO with `wxt submit` once the repository variable `STORE_SUBMIT` is `true`. The store APIs only update an existing listing, so the first version goes through each dashboard by hand. Submission reads these repository settings:

| Kind | Name |
| --- | --- |
| Variable | `CHROME_EXTENSION_ID`, `CHROME_PUBLISHER_ID` |
| Secret | `CHROME_SERVICE_ACCOUNT_CLIENT_EMAIL`, `CHROME_SERVICE_ACCOUNT_PRIVATE_KEY` |
| Secret | `FIREFOX_JWT_ISSUER`, `FIREFOX_JWT_SECRET` (AMO API key) |

## Server integration

Any self-hosted server exposing an OpenAI-compatible API (`/v1/models`) works — for example llama.cpp, vLLM, Ollama, or LM Studio. The extension sends no `Authorization` header (cloud APIs are out of scope; see [docs/design.md](docs/design.md#extension-points-for-cloud-apis)).

- **Profile selection**: determined automatically from the model ID (`/plamo.*translate/i` uses `plamo`, everything else uses `chat`), or overridden in settings.
  - `plamo`: sends raw PFML3 prompts to `/v1/completions` with `add_special_tokens: true`.
  - `chat`: sends a system + user prompt to `/v1/chat/completions`. Use an instruction-tuned model whose chat template supports a system role (e.g. Qwen3 Instruct); templates without a system role (e.g. Gemma 3) frequently drop inline placeholders or hallucinate.
- **Reasoning models**: configure the server to separate or disable reasoning output (e.g. llama.cpp `--reasoning-format`, vLLM `--reasoning-parser`). Unseparated reasoning tokens exhaust `max_tokens` or fail placeholder validation.
- **Concurrency**: browsers cap HTTP/1.1 at 6 concurrent connections per host. Higher parallelism requires HTTP/2 (for example, a TLS reverse proxy in front of the server).

## Platform support and limitations

| Target | Manifest | Local WebGPU model | Notes |
| --- | --- | --- | --- |
| Chrome | MV3 | Yes (offscreen document) | Service worker delegates local inference to an offscreen document |
| Firefox desktop | MV2 (140+) | Firefox 153+ (background page) | Earlier Firefox versions lack default-enabled JSPI for WebGPU Wasm |
| Firefox for Android | MV2 (142+) | No (server only) | MV2 is used so host permissions are granted at install |

On Linux, WebGPU may have to be turned on first:

- **Firefox**: set `dom.webgpu.enabled` to `true` in `about:config`.
- **Chrome**: if the options page says WebGPU is not available, enable `#enable-vulkan`, `#default-angle-vulkan` and `#vulkan-from-angle` in `chrome://flags` (tested with Chromium 159 on X11 and an NVIDIA GPU).

Known limitations:

- **Invalid placeholder output**: if a model drops or breaks inline markup placeholders (`<x0>…</x0>`, `<x1/>`), the segment keeps its original text rather than risking lost links or code.
- **No automatic retry**: failed paragraphs keep their original text and are not retried automatically; the popup reports them and offers a retry.
- **Page edits to translated text**: text nodes a framework updates after translation are translated again, but if a page script edits the translated text itself, that edit stays untranslated and restoring brings back the text from before the edit.
- **Shadow DOM**: open shadow roots attached after translation starts are not auto-discovered (use Pick element or Translate selection); closed shadow roots cannot be accessed.

## Store and privacy

- Store listing copy and permission justifications: [store/listing.md](store/listing.md)
- AMO reviewer notes and reproducible build steps: [store/amo-review-notes.md](store/amo-review-notes.md)
- User-facing privacy policy: [PRIVACY.md](PRIVACY.md)

## License

[Apache License 2.0](LICENSE).

The downloadable in-browser model weights (`plamo-3-translate-0.8b-Q4_0.gguf`) are not distributed in this repository and are governed by the [PLaMo Community License](https://plamo.preferredai.jp/info/plamo-community-license-en).
