import { requireFinished, resolveProfile, type ModelProfile, type ProfileSetting } from "../profiles";
import { EngineUnavailableError, type TranslateRequest, type TranslationEngine } from "./types";

const REQUEST_TIMEOUT_MS = 60_000;

/** The server's base URL with its path, since gateways route by path on one origin. */
export function normalizeBaseUrl(url: string): string {
  const trimmed = url.trim();
  try {
    const u = new URL(trimmed);
    return `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    return trimmed.replace(/\/+$/, "");
  }
}

interface Target {
  model: string;
  profile: ModelProfile;
}

export class ServerEngine implements TranslationEngine {
  private readonly baseUrl: string;
  private targetPromise?: Promise<Target>;

  constructor(
    baseUrl: string,
    private readonly model: string,
    private readonly profile: ProfileSetting = "auto",
  ) {
    this.baseUrl = normalizeBaseUrl(baseUrl);
  }

  private url(path: string): string {
    return `${this.baseUrl}${path}`;
  }

  private async resolveModel(): Promise<string> {
    if (this.model) return this.model;
    const [id] = await this.listModels();
    if (!id) throw new EngineUnavailableError("server lists no models");
    return id;
  }

  private target(): Promise<Target> {
    this.targetPromise ??= this.resolveModel()
      .then((model) => ({ model, profile: resolveProfile(this.profile, model) }))
      .catch((e) => {
        this.targetPromise = undefined;
        throw e;
      });
    return this.targetPromise;
  }

  async id(): Promise<string> {
    const { model, profile } = await this.target();
    return JSON.stringify(["server", this.baseUrl, model, profile.id, profile.version]);
  }

  async listModels(): Promise<string[]> {
    const res = await this.fetchJson<{ data: { id: string }[] }>("/v1/models", {
      signal: AbortSignal.timeout(5_000),
    });
    return res.data.map((m) => m.id);
  }

  async translate(req: TranslateRequest, signal: AbortSignal): Promise<string> {
    const { model, profile } = await this.target();
    const request = profile.request(req);
    const init = (body: object): RequestInit => ({
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, temperature: 0, max_tokens: request.maxTokens, ...body }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    });
    if (request.kind === "completion") {
      type Res = { choices: { text: string; finish_reason?: string | null }[] };
      const res = await this.fetchJson<Res>(
        "/v1/completions",
        init({ prompt: request.prompt, stop: request.stop, add_special_tokens: true }),
      );
      requireFinished(res.choices[0]?.finish_reason);
      return profile.parse(res.choices[0]!.text);
    }
    type Res = { choices: { message: { content: string | null }; finish_reason?: string | null }[] };
    const res = await this.fetchJson<Res>("/v1/chat/completions", init({ messages: request.messages }));
    requireFinished(res.choices[0]?.finish_reason);
    return profile.parse(res.choices[0]!.message.content ?? "");
  }

  private async fetchJson<T>(path: string, init: RequestInit): Promise<T> {
    let res: Response;
    try {
      res = await fetch(this.url(path), init);
    } catch (e) {
      if (init.signal?.aborted && !(init.signal.reason instanceof DOMException && init.signal.reason.name === "TimeoutError")) {
        throw e;
      }
      throw new EngineUnavailableError(`cannot reach ${this.baseUrl}: ${String(e)}`);
    }
    if (res.status >= 500 || res.status === 404) {
      throw new EngineUnavailableError(`${this.baseUrl} answered ${res.status}`);
    }
    if (!res.ok) throw new Error(`${path} failed with ${res.status}: ${await res.text()}`);
    return (await res.json()) as T;
  }
}
