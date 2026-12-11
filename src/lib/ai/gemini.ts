import "server-only";
import { createSseParser, readChunk, shouldFallBack } from "@/lib/ai/stream";

/**
 * Talks to Google's Gemini API for 7AI, from the server only: the key never
 * reaches a browser. Models are tried in order; one that is overloaded,
 * rate-limited or gone hands the question to the next before any of the
 * answer has been shown. Once text has gone out, a failure ends the answer
 * instead, because a second model would start the answer over.
 */

const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";
/** How long a model may take to start answering. */
const START_TIMEOUT_MS = 25_000;
/** How long an answer may pause between pieces. */
const IDLE_TIMEOUT_MS = 30_000;

export interface GeminiTurn {
  role: "user" | "model";
  text: string;
}

export type GeminiEvent =
  | { type: "model"; model: string }
  | { type: "text"; text: string }
  | { type: "done"; finish: string | null }
  | { type: "error"; code: "unavailable" | "blocked" | "interrupted" | "config" };

interface StreamOptions {
  apiKey: string;
  models: string[];
  system: string;
  turns: GeminiTurn[];
  signal: AbortSignal;
}

export async function* streamGemini(options: StreamOptions): AsyncGenerator<GeminiEvent> {
  const body = JSON.stringify({
    systemInstruction: { parts: [{ text: options.system }] },
    contents: options.turns.map((turn) => ({ role: turn.role, parts: [{ text: turn.text }] })),
    generationConfig: { temperature: 0.6, topP: 0.95, maxOutputTokens: 8192 },
  });

  for (const [index, model] of options.models.entries()) {
    const last = index === options.models.length - 1;
    if (options.signal.aborted) return;

    const controller = new AbortController();
    const abort = () => controller.abort();
    options.signal.addEventListener("abort", abort, { once: true });
    let timer = setTimeout(abort, START_TIMEOUT_MS);
    const touch = () => {
      clearTimeout(timer);
      timer = setTimeout(abort, IDLE_TIMEOUT_MS);
    };

    const state = { sent: false, finish: null as string | null, blocked: null as string | null };
    try {
      let response: Response;
      try {
        response = await fetch(`${ENDPOINT}/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-goog-api-key": options.apiKey },
          body,
          signal: controller.signal,
          cache: "no-store",
        });
      } catch (error) {
        if (options.signal.aborted) return;
        console.warn("[7ai] model unreachable", { model, error: error instanceof Error ? error.name : "unknown" });
        if (last) yield { type: "error", code: "unavailable" };
        continue;
      }

      if (!response.ok || !response.body) {
        const detail = (await response.text().catch(() => "")).slice(0, 300);
        console.warn("[7ai] model refused", { model, status: response.status, detail });
        if (response.status === 401 || response.status === 403) {
          yield { type: "error", code: "config" };
          return;
        }
        if (shouldFallBack(response.status) && !last) continue;
        yield { type: "error", code: response.status === 400 ? "blocked" : "unavailable" };
        return;
      }

      touch();
      const parser = createSseParser();
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let broken = false;

      const handle = function* (payloads: string[]): Generator<GeminiEvent> {
        for (const payload of payloads) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(payload);
          } catch {
            continue;
          }
          const chunk = readChunk(parsed);
          if (chunk.blocked) state.blocked = chunk.blocked;
          if (chunk.finish) state.finish = chunk.finish;
          if (chunk.text) {
            if (!state.sent) {
              state.sent = true;
              yield { type: "model", model };
            }
            yield { type: "text", text: chunk.text };
          }
        }
      };

      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          touch();
          yield* handle(parser.push(value));
        }
        yield* handle(parser.flush());
      } catch (error) {
        if (options.signal.aborted) return;
        broken = true;
        console.warn("[7ai] answer cut off", { model, sent: state.sent, error: error instanceof Error ? error.name : "unknown" });
      } finally {
        reader.releaseLock();
      }

      if (broken) {
        if (!state.sent && !last) continue;
        yield { type: "error", code: state.sent ? "interrupted" : "unavailable" };
        return;
      }
      if (!state.sent) {
        // An empty answer: refused for safety, or the model gave up. Another
        // model will refuse a blocked question the same way.
        if (state.blocked || ["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST"].includes(state.finish ?? "")) {
          yield { type: "error", code: "blocked" };
          return;
        }
        if (!last) continue;
        yield { type: "error", code: "unavailable" };
        return;
      }
      yield { type: "done", finish: state.finish };
      return;
    } finally {
      clearTimeout(timer);
      options.signal.removeEventListener("abort", abort);
    }
  }
}
