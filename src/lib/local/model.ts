export const LOCAL_MODEL_ID = "plamo-3-translate-0.8b-Q4_0";
// The Firefox end-to-end build points this at a local server (.env.e2e): WebDriver cannot
// intercept the download the way Playwright does for Chromium. Node has no import.meta.env.
export const LOCAL_MODEL_URL: string =
  import.meta.env?.WXT_LOCAL_MODEL_URL ??
  "https://huggingface.co/pfnet/plamo-3-translate-0.8b-GGUF/resolve/main/plamo-3-translate-0.8b-Q4_0.gguf";
