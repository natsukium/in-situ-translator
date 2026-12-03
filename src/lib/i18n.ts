import { browser } from "wxt/browser";
type MessageKey = Exclude<Parameters<typeof browser.i18n.getMessage>[0], `@@${string}`>;

export function t(key: MessageKey, ...substitutions: string[]): string {
  return browser.i18n.getMessage(key, substitutions);
}

// getUILanguage() can name a different language from the one the messages were picked for
// (Chromium on macOS takes messages from the system languages), so pages follow @@ui_locale.
function messagesLocale(): string {
  return browser.i18n.getMessage("@@ui_locale").replace("_", "-");
}

export function localizeDocument(doc: Document = document): void {
  doc.documentElement.lang = messagesLocale();
  for (const el of doc.querySelectorAll<HTMLElement>("[data-i18n]")) {
    el.textContent = t(el.dataset.i18n as MessageKey);
  }
  for (const el of doc.querySelectorAll<HTMLElement>("[data-i18n-aria-label]")) {
    el.setAttribute("aria-label", t(el.dataset.i18nAriaLabel as MessageKey));
  }
}

/** Language names for the UI, in the browser's language; the English names in LANGUAGES stay in the prompts. */
export function languageName(code: string, fallback: string): string {
  try {
    const name = new Intl.DisplayNames([messagesLocale()], { type: "language", fallback: "none" }).of(code);
    return name ?? fallback;
  } catch {
    return fallback;
  }
}
