import { fileURLToPath } from "node:url";
import { defineConfig } from "wxt";

export default defineConfig({
  srcDir: "src",
  zip: {
    excludeSources: ["store/**/*.png", "test-results/**", "reports/**"],
  },
  hooks: {
    // An asset import would inline the 10 MB wasm as base64 into Firefox's single-file background script.
    "build:publicAssets": (_wxt, files) => {
      files.push({
        absoluteSrc: fileURLToPath(import.meta.resolve("@wllama/wllama/wllama.wasm")),
        relativeDest: "wllama.wasm",
      });
    },
    "prepare:publicPaths": (_wxt, paths) => {
      paths.push("wllama.wasm");
    },
  },
  manifest: ({ browser }) => ({
    name: "__MSG_extName__",
    description: "__MSG_extDescription__",
    default_locale: "en",
    homepage_url: "https://github.com/natsukium/in-situ-translator",
    permissions: [
      "storage",
      "contextMenus",
      ...(browser === "chrome" ? ["offscreen", "scripting"] : []),
    ],
    host_permissions: ["<all_urls>"],
    commands: {
      "toggle-page": {
        suggested_key: { default: "Alt+Shift+T" },
        description: "__MSG_commandTogglePage__",
      },
      "translate-selection": {
        suggested_key: { default: "Alt+Shift+S" },
        description: "__MSG_commandTranslateSelection__",
      },
      "pick-element": {
        suggested_key: { default: "Alt+Shift+E" },
        description: "__MSG_commandPickElement__",
      },
    },
    // wllama starts its workers from blob: URLs, which Firefox's extension pages refuse
    // unless worker-src names blob:; Chrome's do not need it.
    content_security_policy: {
      extension_pages:
        browser === "firefox"
          ? "script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; object-src 'self'"
          : "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
    },
    browser_specific_settings: {
      gecko: {
        id: "in-situ-translator@natsukium",
        strict_min_version: "140.0",
        data_collection_permissions: { required: ["none"] },
      },
      gecko_android: { strict_min_version: "142.0" },
    },
  }),
});
