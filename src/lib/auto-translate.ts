import { LANGUAGES } from "./languages";
import type { Languages } from "./messages";
import type { Settings } from "./settings";

const TRADITIONAL_CHINESE = /^zh-(hant|tw|hk|mo)\b/;

/** Maps a BCP 47 tag to a code in LANGUAGES, or undefined for a language the extension does not offer. */
export function normalizeLanguage(tag: string | undefined): string | undefined {
  const lower = tag?.trim().toLowerCase().replace(/_/g, "-");
  if (!lower) return undefined;
  if (lower === "zh" || lower.startsWith("zh-")) return TRADITIONAL_CHINESE.test(lower) ? "zh-hant" : "zh-hans";
  if (lower in LANGUAGES) return lower;
  const base = lower.split("-")[0]!;
  return base in LANGUAGES ? base : undefined;
}

type Rules = Pick<Settings, "alwaysTranslate" | "neverTranslate" | "alwaysTranslateLanguages" | "targetLang">;

/**
 * Whether a page should be translated as soon as it loads. A site's own rule outranks its
 * language's, and no rule translates a page already in the target language.
 */
export function shouldAutoTranslate(hostname: string, pageLang: string | undefined, rules: Rules): boolean {
  if (rules.neverTranslate.includes(hostname) || pageLang === rules.targetLang) return false;
  if (rules.alwaysTranslate.includes(hostname)) return true;
  return pageLang !== undefined && rules.alwaysTranslateLanguages.includes(pageLang);
}

export interface DetectedLanguage {
  isReliable: boolean;
  languages: { language: string; percentage: number }[];
}

const SAMPLE_LENGTH = 2000;

/**
 * The page's language from its text, falling back to its `lang` attribute: pages often keep
 * a template's `lang` whatever language the content is in, while a short or empty text gives
 * the detector too little to go on.
 */
export async function detectPageLanguage(
  doc: Document,
  detect: (text: string) => Promise<DetectedLanguage>,
): Promise<string | undefined> {
  const text = (doc.body?.innerText ?? "").slice(0, SAMPLE_LENGTH);
  try {
    const result = await detect(text);
    const top = result.languages[0];
    if (result.isReliable && top) return normalizeLanguage(top.language);
  } catch {}
  return normalizeLanguage(doc.documentElement.lang);
}

/**
 * The languages to translate the page between. A source the reader named is a default for
 * pages whose language is not known; a detected language overrides it, since sending French
 * text as English misleads the model. "auto" is left for the model to work out.
 */
export function pageLanguages({ sourceLang, targetLang }: Languages, pageLang: string | undefined): Languages {
  return { sourceLang: sourceLang !== "auto" && pageLang ? pageLang : sourceLang, targetLang };
}
