import type { TranslateRequest } from "./engines/types";
import { LANGUAGES } from "./languages";
import { buildPrompt, cleanOutput, STOP_SEQUENCES } from "./pfml";

export interface ChatMessage {
  role: "system" | "user";
  content: string;
}

export interface CompletionRequest {
  kind: "completion";
  prompt: string;
  stop: string[];
  maxTokens: number;
}

export type ModelRequest = CompletionRequest | { kind: "chat"; messages: ChatMessage[]; maxTokens: number };

/** How a model wants to be asked, apart from where it is served. */
export interface ModelProfile<R extends ModelRequest = ModelRequest> {
  /** With `version`, part of the cache key: bump it whenever the prompt or parsing changes. */
  id: string;
  version: number;
  request(req: TranslateRequest): R;
  parse(output: string): string;
}

export const plamoProfile: ModelProfile<CompletionRequest> = {
  id: "plamo",
  version: 2,
  request: (req) => ({
    kind: "completion",
    prompt: buildPrompt(req),
    stop: STOP_SEQUENCES,
    maxTokens: Math.min(2048, 64 + req.text.length),
  }),
  parse: cleanOutput,
};

function languageName(code: string): string {
  const name = LANGUAGES[code];
  if (!name) throw new Error(`unknown language code: ${code}`);
  return name;
}

const PLACEHOLDER = /<\/?x\d+\/?>/;

export const chatProfile: ModelProfile = {
  id: "chat",
  version: 3,
  request: (req) => {
    const target = languageName(req.targetLang);
    const source = req.sourceLang === "auto" ? undefined : languageName(req.sourceLang);
    const task = source
      ? `Translate the user's text from ${source} into ${target}.`
      : `Detect the language of the user's text and translate it into ${target}.`;
    const system = [
      "You are a translation engine for web pages.",
      task,
      ...(req.context ? [`The text comes from a page titled ${JSON.stringify(req.context)}. Use the title only to choose terms; do not translate it.`] : []),
      "Reply with the translation only: no explanations, notes, quotes or code fences.",
      // Told about tags, small models wrap short untagged labels such as "Products" in invented ones.
      ...(PLACEHOLDER.test(req.text)
        ? [
            "The text may contain markup tags such as <x0>…</x0> and <x1/>. Keep every tag exactly once, with the same number and form, " +
              "around the words it marks in the translation; you may move tags to fit the target language's word order.",
          ]
        : []),
    ].join("\n");
    return {
      kind: "chat",
      messages: [
        { role: "system", content: system },
        { role: "user", content: req.text },
      ],
      // Chat tokenizers can spend more tokens than PLaMo's on the same text.
      maxTokens: Math.min(4096, 128 + 2 * req.text.length),
    };
  },
  parse: (output) => output.trim(),
};

export type ProfileSetting = "auto" | "plamo" | "chat";

export function resolveProfile(setting: ProfileSetting, modelId: string): ModelProfile {
  if (setting === "plamo") return plamoProfile;
  if (setting === "chat") return chatProfile;
  return /plamo.*translate/i.test(modelId) ? plamoProfile : chatProfile;
}

/** Throws unless generation ended on its own: a `length` stop leaves a prefix that looks complete. */
export function requireFinished(finishReason: string | null | undefined): void {
  if (finishReason !== "stop") {
    throw new Error(`generation did not finish (${finishReason ?? "no finish reason"})`);
  }
}
