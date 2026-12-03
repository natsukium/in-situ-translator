export const STOP_SEQUENCES = ["<|plamo:tag|>", "<|plamo:bos|>"];

const RESERVED = "<|plamo:";

export interface PromptOptions {
  text: string;
  sourceLang: string;
  targetLang: string;
  context?: string;
}

/**
 * Builds the PFML3 prompt. Text holding a PFML token is refused, because the server parses
 * special tokens in the prompt and the text could restructure it; the model's official chat
 * template refuses it for the same reason.
 */
export function buildPrompt({ text, sourceLang, targetLang, context }: PromptOptions): string {
  if (text.includes(RESERVED)) throw new Error("the text contains a reserved PFML token");
  // A title is only a hint, so one holding a PFML token is left out rather than failing the text.
  const contextPart = context && !context.includes(RESERVED) ? `<|plamo:tag|>context<|plamo:msg|>${context}` : "";
  const input =
    sourceLang === "auto"
      ? "<|plamo:tag|>input"
      : `<|plamo:tag|>input<|plamo:key|>lang<|plamo:val|>${sourceLang}`;
  return (
    "<|plamo:tag|>dataset<|plamo:msg|>translation" +
    contextPart +
    `${input}<|plamo:msg|>${text}` +
    `<|plamo:tag|>output<|plamo:key|>lang<|plamo:val|>${targetLang}<|plamo:msg|>`
  );
}

export function cleanOutput(output: string): string {
  let out = output;
  for (const stop of STOP_SEQUENCES) {
    const i = out.indexOf(stop);
    if (i !== -1) out = out.slice(0, i);
  }
  return out.trim();
}
