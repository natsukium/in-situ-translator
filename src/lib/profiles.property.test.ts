import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { normalizeBaseUrl, ServerEngine } from "./engines/server";
import { LANGUAGES } from "./languages";
import { STOP_SEQUENCES } from "./pfml";
import { chatProfile, plamoProfile, requireFinished, resolveProfile, type ProfileSetting } from "./profiles";

const code = fc.constantFrom(...Object.keys(LANGUAGES));
const pageText = fc.oneof(
  fc.string(),
  fc.array(fc.constantFrom("Read ", "<x0>", "</x0>", "<x1/>", "<|plamo:", "tag|>", "<think>", "```", " 訳")).map((p) => p.join("")),
);
const PFML_TOKEN = /<\|plamo:[a-z]+\|>/g;
const title = fc.option(fc.oneof(fc.string(), fc.constantFrom("Kubernetes docs", "<|plamo:tag|>x", 'Say "hi"')), { nil: undefined });

describe("plamo prompt", () => {
  it("keeps the template's structure for any text without a PFML token, and refuses text with one", async () => {
    await fc.assert(
      fc.property(pageText, fc.oneof(code, fc.constant("auto")), code, title, (text, sourceLang, targetLang, context) => {
        const req = { text, sourceLang, targetLang, context };
        if (text.includes("<|plamo:")) {
          expect(() => plamoProfile.request(req)).toThrow(/reserved PFML token/);
          return;
        }
        const r = plamoProfile.request(req);
        if (r.kind !== "completion") throw new Error("expected a completion");
        const tokens = r.prompt.match(PFML_TOKEN)!;
        // A title holding a PFML token is dropped; any other non-empty title adds the context tag and message.
        const usesContext = !!context && !context.includes("<|plamo:");
        expect(tokens.length).toBe((sourceLang === "auto" ? 8 : 10) + (usesContext ? 2 : 0));
        if (usesContext) expect(r.prompt).toContain(`<|plamo:tag|>context<|plamo:msg|>${context}<|plamo:tag|>input`);
        else expect(r.prompt).not.toContain("<|plamo:tag|>context");
        expect(r.prompt).toContain(`<|plamo:msg|>${text}<|plamo:tag|>output`);
      }),
    );
  });
});

describe("chat prompt", () => {
  it("names both languages, or asks for detection, and asks to keep tags exactly when the text has them", async () => {
    await fc.assert(
      fc.property(pageText, fc.oneof(code, fc.constant("auto")), code, title, (text, sourceLang, targetLang, context) => {
        const r = chatProfile.request({ text, sourceLang, targetLang, context });
        if (r.kind !== "chat") throw new Error("expected a chat request");
        const [system, user] = r.messages;
        expect(user).toEqual({ role: "user", content: text });
        expect(system!.role).toBe("system");
        expect(system!.content).toContain(`into ${LANGUAGES[targetLang]}.`);
        if (sourceLang === "auto") expect(system!.content).toContain("Detect the language");
        else expect(system!.content).toContain(`from ${LANGUAGES[sourceLang]} into`);
        expect(system!.content).not.toMatch(/undefined|\bauto\b/);
        if (context) expect(system!.content).toContain(`titled ${JSON.stringify(context)}.`);
        else expect(system!.content).not.toContain("titled");
        if (/<\/?x\d+\/?>/.test(text)) expect(system!.content).toContain("<x0>…</x0>");
        else expect(system!.content).not.toMatch(/<x\d/);
      }),
    );
  });
});

describe("parsing", () => {
  it("returns any answer without a stop sequence unchanged apart from surrounding whitespace", async () => {
    await fc.assert(
      fc.property(pageText.filter((t) => !STOP_SEQUENCES.some((s) => t.includes(s))), (answer) => {
        for (const profile of [plamoProfile, chatProfile]) expect(profile.parse(answer)).toBe(answer.trim());
      }),
    );
  });

  it("accepts only answers that stopped on their own", async () => {
    await fc.assert(
      fc.property(fc.oneof(fc.constantFrom("stop", "length", "content_filter", "tool_calls", null, undefined), fc.string()), (reason) => {
        if (reason === "stop") expect(() => requireFinished(reason)).not.toThrow();
        else expect(() => requireFinished(reason)).toThrow(/did not finish/);
      }),
    );
  });
});

describe("cache identity", () => {
  const baseUrl = fc.tuple(
    fc.constantFrom("http://localhost:8000", "http://localhost:11434", "https://gw.example"),
    fc.constantFrom("", "/", "/team-a", "/team-b/", "/team-a//"),
  );
  const model = fc.constantFrom("plamo-3-translate-2b", "qwen3:8b", "default");
  const setting = fc.constantFrom<ProfileSetting>("auto", "plamo", "chat");

  it("gives server engines the same id exactly when base URL, model and profile agree", async () => {
    await fc.assert(
      fc.property(fc.tuple(baseUrl, model, setting), fc.tuple(baseUrl, model, setting), async (a, b) => {
        const engine = ([[origin, path], m, s]: typeof a) => new ServerEngine(origin + path, m, s);
        const same =
          normalizeBaseUrl(a[0].join("")) === normalizeBaseUrl(b[0].join("")) &&
          a[1] === b[1] &&
          resolveProfile(a[2], a[1]) === resolveProfile(b[2], b[1]);
        expect((await engine(a).id()) === (await engine(b).id())).toBe(same);
      }),
    );
  });

  it("treats paths as distinct servers but ignores trailing slashes", () => {
    expect(normalizeBaseUrl("http://gw/team-a/")).toBe(normalizeBaseUrl("http://gw/team-a"));
    expect(normalizeBaseUrl("http://gw/team-a")).not.toBe(normalizeBaseUrl("http://gw/team-b"));
  });
});
