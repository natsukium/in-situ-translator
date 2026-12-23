# AMO review notes

## Notes to reviewer

```
The extension translates page text with a server the user configures (default http://localhost:8000, any OpenAI-compatible API) or with a model run in the browser on WebGPU.

To test without a server: Settings > Engine > "In-browser model only", then "Download model" (522 MiB from huggingface.co; needs Firefox 153+ with WebGPU; on Linux, set dom.webgpu.enabled to true in about:config). Then open any English page and press Alt+Shift+T.

wllama.wasm is llama.cpp compiled to WebAssembly by the wllama project (https://github.com/ngxson/wllama, tag 4.0.0) with two small patches and one compiler flag changed in nix/wllama/. It is built from source with Nix; the build steps are in store/amo-review-notes.md in the source archive.

Data collection is declared as "none": page text is sent only to the server URL the user enters, which is not operated by the developer.
```

## Building from the source archive

The build is pinned by `flake.lock` (Node.js, pnpm, Emscripten and the wllama sources) and `pnpm-lock.yaml`, so it reproduces the submitted files on Linux (x86_64 or aarch64) or macOS (Apple silicon).

1. Install Nix with flakes enabled, for example:

   ```sh
   curl -L https://nixos.org/nix/install | sh -s -- --daemon
   echo "experimental-features = nix-command flakes" | sudo tee -a /etc/nix/nix.conf
   ```

   Open a new shell afterwards.

2. Extract the source archive and enter the build environment. The first run builds wllama (llama.cpp with Emscripten) from source, which takes several minutes; the result is linked at `.wllama`.

   ```sh
   nix develop
   ```

3. Inside that shell, install the dependencies and build:

   ```sh
   pnpm install --frozen-lockfile
   pnpm zip:firefox
   ```

The unpacked build is `.output/firefox-mv2/`, and `.output/in-situ-translator-<version>-firefox.zip` is the submitted package.

The JavaScript is bundled by WXT (Vite) and minified; `src/` holds the original TypeScript. `wllama.wasm` is copied unchanged from `.wllama/wllama.wasm`.
