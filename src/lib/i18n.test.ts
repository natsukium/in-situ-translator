import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const dir = "public/_locales";
const load = (locale: string) => JSON.parse(readFileSync(`${dir}/${locale}/messages.json`, "utf8")) as Record<string, { message: string }>;
const placeholders = (s: string) => [...s.matchAll(/\$\d/g)].map((m) => m[0]).sort();

describe("locale files", () => {
  const en = load("en");
  for (const locale of readdirSync(dir)) {
    it(`${locale} defines each message key once`, () => {
      // JSON.parse keeps the last of two equal keys, so a duplicate silently replaces a message.
      const keys = [...readFileSync(`${dir}/${locale}/messages.json`, "utf8").matchAll(/^ {2}"(\w+)":/gm)].map((m) => m[1]);
      expect(keys.filter((k, i) => keys.indexOf(k) !== i)).toEqual([]);
    });
  }
  for (const locale of readdirSync(dir).filter((l) => l !== "en")) {
    const other = load(locale);
    it(`${locale} has exactly the English message keys`, () => {
      expect(Object.keys(other).sort()).toEqual(Object.keys(en).sort());
    });
    it(`${locale} keeps every substitution of the English message`, () => {
      for (const [key, { message }] of Object.entries(en)) {
        expect(placeholders(other[key]!.message), key).toEqual(placeholders(message));
      }
    });
  }
});
