export interface TranslateRequest {
  text: string;
  sourceLang: string;
  targetLang: string;
  /** The page title, to help with terminology; never translated itself. */
  context?: string;
}

export interface TranslationEngine {
  /** Identifies the model so cached translations from different models stay separate. */
  id(): Promise<string>;
  translate(req: TranslateRequest, signal: AbortSignal): Promise<string>;
}

/** The engine cannot serve requests at all, as opposed to failing on one input. */
export class EngineUnavailableError extends Error {
  override name = "EngineUnavailableError";
}
