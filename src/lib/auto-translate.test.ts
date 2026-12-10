// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { detectPageLanguage, normalizeLanguage, pageLanguages, shouldAutoTranslate, type DetectedLanguage } from "./auto-translate";

describe("normalizeLanguage", () => {
  it("keeps a code the extension offers and drops a region it does not", () => {
    expect(normalizeLanguage("en")).toBe("en");
    expect(normalizeLanguage("en-US")).toBe("en");
    expect(normalizeLanguage("de_AT")).toBe("de");
  });

  it("tells Simplified from Traditional Chinese by script or region", () => {
    expect(normalizeLanguage("zh")).toBe("zh-hans");
    expect(normalizeLanguage("zh-CN")).toBe("zh-hans");
    expect(normalizeLanguage("zh-Hant-TW")).toBe("zh-hant");
    expect(normalizeLanguage("zh-TW")).toBe("zh-hant");
  });

  it("gives nothing for a missing or unoffered language", () => {
    expect(normalizeLanguage(undefined)).toBeUndefined();
    expect(normalizeLanguage("")).toBeUndefined();
    expect(normalizeLanguage("tlh")).toBeUndefined();
  });
});

describe("shouldAutoTranslate", () => {
  const rules = { alwaysTranslate: [], neverTranslate: [], alwaysTranslateLanguages: ["en"], targetLang: "ja" };

  it("translates a page in a language marked always", () => {
    expect(shouldAutoTranslate("a.example", "en", rules)).toBe(true);
    expect(shouldAutoTranslate("a.example", "fr", rules)).toBe(false);
    expect(shouldAutoTranslate("a.example", undefined, rules)).toBe(false);
  });

  it("leaves a site marked never alone, whatever its language", () => {
    expect(shouldAutoTranslate("a.example", "en", { ...rules, neverTranslate: ["a.example"] })).toBe(false);
  });

  it("translates a site marked always in any language, or one not detected", () => {
    expect(shouldAutoTranslate("a.example", "fr", { ...rules, alwaysTranslate: ["a.example"] })).toBe(true);
    expect(shouldAutoTranslate("a.example", undefined, { ...rules, alwaysTranslate: ["a.example"] })).toBe(true);
  });

  it("does not translate a page already in the target language, whatever the rules", () => {
    expect(shouldAutoTranslate("a.example", "ja", { ...rules, alwaysTranslateLanguages: ["ja"] })).toBe(false);
    expect(shouldAutoTranslate("a.example", "ja", { ...rules, alwaysTranslate: ["a.example"] })).toBe(false);
  });
});

describe("detectPageLanguage", () => {
  const page = (lang: string, text: string) => {
    document.documentElement.lang = lang;
    document.body.innerText = text;
    return document;
  };
  const detector = (result: DetectedLanguage) => async () => result;

  it("trusts a reliable detection over the lang attribute", async () => {
    const detect = detector({ isReliable: true, languages: [{ language: "fr", percentage: 97 }] });
    expect(await detectPageLanguage(page("en", "Bonjour à tous"), detect)).toBe("fr");
  });

  it("falls back to the lang attribute when detection is unreliable or fails", async () => {
    expect(await detectPageLanguage(page("de", "ok"), detector({ isReliable: false, languages: [] }))).toBe("de");
    const failing = async (): Promise<DetectedLanguage> => {
      throw new Error("unsupported");
    };
    expect(await detectPageLanguage(page("de-AT", "ok"), failing)).toBe("de");
  });
});

describe("pageLanguages", () => {
  it("translates from the detected language rather than the configured source", () => {
    expect(pageLanguages({ sourceLang: "en", targetLang: "ja" }, "fr")).toEqual({ sourceLang: "fr", targetLang: "ja" });
  });

  it("keeps the configured source for a page whose language is not known", () => {
    expect(pageLanguages({ sourceLang: "en", targetLang: "ja" }, undefined)).toEqual({ sourceLang: "en", targetLang: "ja" });
  });

  it("leaves automatic source detection to the model", () => {
    expect(pageLanguages({ sourceLang: "auto", targetLang: "ja" }, "fr")).toEqual({ sourceLang: "auto", targetLang: "ja" });
  });
});
