import http from "node:http";
import type { AddressInfo } from "node:net";

const PROMPT =
  /<\|plamo:tag\|>input(?:<\|plamo:key\|>lang<\|plamo:val\|>([^<]*))?<\|plamo:msg\|>([\s\S]*)<\|plamo:tag\|>output<\|plamo:key\|>lang<\|plamo:val\|>([^<]*)<\|plamo:msg\|>$/;

const CHAT_TARGET = / into ([^.\n]+)\./;

export interface Completion {
  text: string;
  /** The source language a PFML prompt names; undefined for "auto" and for chat prompts. */
  sourceLang?: string;
  targetLang: string;
  /** The client gave up on it before it was answered. */
  aborted: boolean;
  answered: boolean;
  /** Which endpoint it came through. */
  api: "completions" | "chat";
}

/**
 * An OpenAI-compatible server that "translates" by prefixing the target language, keeping
 * placeholders intact: the code on /v1/completions (PFML), the name on /v1/chat/completions. It also serves the test pages, so the content
 * script sees an ordinary http origin.
 */
export class FakeServer {
  readonly received: Completion[] = [];
  readonly pages = new Map<string, string>();
  /** While held, completions wait until `release()` instead of being answered. */
  private held: (() => void)[] | undefined;
  private server = http.createServer((req, res) => void this.handle(req, res));
  url = "";
  /** What /v1/models lists. */
  models = ["fake-plamo-translate"];
  /** Overrides the answer, e.g. to return broken placeholders. */
  answer: ((text: string) => string) | undefined;

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    this.release();
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }

  hold(): void {
    this.held ??= [];
  }

  release(): void {
    const waiting = this.held ?? [];
    this.held = undefined;
    waiting.forEach((answer) => answer());
  }

  page(path: string, body: string, head = ""): string {
    this.pages.set(path, `<!doctype html><html><head><meta charset="utf-8"><title>${path}</title>${head}</head><body>${body}</body></html>`);
    return `${this.url}${path}`;
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const path = new URL(req.url ?? "/", this.url).pathname;
    const page = this.pages.get(path);
    if (req.method === "GET" && page !== undefined) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(page);
    } else if (req.method === "GET" && path === "/v1/models") {
      json(res, { data: this.models.map((id) => ({ id })) });
    } else if (req.method === "POST" && (path === "/v1/completions" || path === "/v1/chat/completions")) {
      const api = path === "/v1/completions" ? "completions" : "chat";
      let text = "";
      let sourceLang: string | undefined;
      let targetLang = "";
      if (api === "completions") {
        const body = JSON.parse(await readBody(req)) as { prompt: string };
        [, sourceLang, text = "", targetLang = ""] = PROMPT.exec(body.prompt) ?? [];
      } else {
        const body = JSON.parse(await readBody(req)) as { messages: { role: string; content: string }[] };
        text = body.messages.find((m) => m.role === "user")?.content ?? "";
        targetLang = CHAT_TARGET.exec(body.messages.find((m) => m.role === "system")?.content ?? "")?.[1] ?? "";
      }
      const completion: Completion = { text, sourceLang, targetLang, aborted: false, answered: false, api };
      this.received.push(completion);
      res.on("close", () => {
        if (!completion.answered) completion.aborted = true;
      });
      const answer = () => {
        if (completion.aborted) return;
        completion.answered = true;
        const translation = this.answer?.(text) ?? `[${targetLang}] ${text}`;
        const choice =
          api === "completions"
            ? { text: `${translation}<|plamo:tag|>`, finish_reason: "stop" }
            : { message: { role: "assistant", content: translation }, finish_reason: "stop" };
        json(res, { choices: [choice] });
      };
      if (this.held) this.held.push(answer);
      else answer();
    } else {
      res.writeHead(404).end();
    }
  }
}

function json(res: http.ServerResponse, value: unknown): void {
  res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(value));
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => (data += chunk));
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

/** The body of a Playwright `server` fixture. */
export async function useFakeServer(use: (server: FakeServer) => Promise<void>): Promise<void> {
  const server = new FakeServer();
  await server.start();
  await use(server);
  await server.stop();
}
