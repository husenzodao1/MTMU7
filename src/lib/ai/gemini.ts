import "server-only";
import { createSseParser, readChunk, shouldFallBack, thinkingFor, type GeminiCall } from "@/lib/ai/stream";

/**
 * Talks to Google's Gemini API for 7AI, from the server only: the key never
 * reaches a browser. Models are tried in order; one that is overloaded,
 * rate-limited or gone hands the question to the next before any of the
 * answer has been shown. Once text has gone out, a failure ends the answer
 * instead, because a second model would start the answer over.
 *
 * The model may look things up first (tools: the school's library, people,
 * news… as the person could on the site). Each look-up is run by the caller
 * and its result sent back; a few rounds at most, then it must answer.
 */

const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";
/**
 * Keys that start with "AQ." are Vertex AI (express mode) keys: Google's
 * Gemini API refuses them, but Vertex AI answers to them with the same
 * request and the same stream.
 */
const VERTEX_ENDPOINT = "https://aiplatform.googleapis.com/v1/publishers/google/models";

export function endpointFor(apiKey: string): string {
  return apiKey.startsWith("AQ.") ? VERTEX_ENDPOINT : ENDPOINT;
}
/** How long a model may take to start answering. */
const START_TIMEOUT_MS = 20_000;
/** How long an answer may pause between pieces. */
const IDLE_TIMEOUT_MS = 25_000;
/** Look-ups per answer, at most. */
const MAX_TOOL_ROUNDS = 3;

export interface GeminiImage {
  mimeType: string;
  /** Base64, without the data: prefix. */
  data: string;
}

export interface GeminiTurn {
  role: "user" | "model";
  text: string;
  /** Photos sent with this question (only the newest question carries them). */
  images?: GeminiImage[];
}

export interface GeminiTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export type GeminiEvent =
  | { type: "model"; model: string }
  | { type: "tool"; name: string }
  | { type: "text"; text: string }
  | { type: "done"; finish: string | null }
  | { type: "error"; code: "unavailable" | "blocked" | "interrupted" | "config"; detail?: string };

interface StreamOptions {
  apiKey: string;
  models: string[];
  system: string;
  turns: GeminiTurn[];
  signal: AbortSignal;
  tools?: GeminiTool[];
  /** Runs one look-up the model asked for; its answer goes back to the model. */
  runTool?: (call: GeminiCall) => Promise<Record<string, unknown>>;
}

type Part = Record<string, unknown>;
type Content = { role: "user" | "model"; parts: Part[] };

function contentsOf(turns: GeminiTurn[]): Content[] {
  return turns.map((turn) => {
    const parts: Part[] = [];
    for (const image of turn.images ?? []) parts.push({ inlineData: { mimeType: image.mimeType, data: image.data } });
    if (turn.text) parts.push({ text: turn.text });
    if (parts.length === 0) parts.push({ text: "…" });
    return { role: turn.role, parts };
  });
}

/** One request to one model: what came back. */
type Attempt =
  | { kind: "ok"; calls: GeminiCall[]; parts: Part[]; finish: string | null; blocked: string | null }
  | { kind: "refused"; status: number; detail: string }
  | { kind: "broken" }
  | { kind: "aborted" };

export async function* streamGemini(options: StreamOptions): AsyncGenerator<GeminiEvent, void, undefined> {
  const tools = options.tools && options.tools.length > 0 && options.runTool ? options.tools : null;

  models: for (const [index, model] of options.models.entries()) {
    const last = index === options.models.length - 1;
    if (options.signal.aborted) return;
    const contents = contentsOf(options.turns);
    const progress = { text: false };

    for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
      // The last round has no tools: it answers with what it has.
      const allowTools = Boolean(tools) && round < MAX_TOOL_ROUNDS;
      const thinking = thinkingFor(model);
      const body = JSON.stringify({
        systemInstruction: { parts: [{ text: options.system }] },
        contents,
        ...(allowTools && tools ? { tools: [{ functionDeclarations: tools }] } : {}),
        generationConfig: { maxOutputTokens: 8192, ...(thinking ? { thinkingConfig: thinking } : {}) },
      });

      const attempt = yield* request(options, model, body, progress);
      const fresh = !progress.text && round === 0;

      if (attempt.kind === "aborted") return;
      if (attempt.kind === "refused") {
        console.warn("[7ai] model refused", { model, status: attempt.status, detail: attempt.detail });
        if (attempt.status === 401 || attempt.status === 403) {
          yield { type: "error", code: "config" };
          return;
        }
        if (fresh && shouldFallBack(attempt.status) && !last) continue models;
        yield { type: "error", code: progress.text ? "interrupted" : attempt.status === 400 ? "blocked" : "unavailable", detail: `${model} ${attempt.status}` };
        return;
      }
      if (attempt.kind === "broken") {
        if (fresh && !last) continue models;
        yield { type: "error", code: progress.text ? "interrupted" : "unavailable", detail: `${model} broken` };
        return;
      }

      if (attempt.calls.length > 0 && allowTools && options.runTool) {
        // The model's turn goes back exactly as it came, then the answers to its look-ups.
        contents.push({ role: "model", parts: attempt.parts });
        const answers: Part[] = [];
        for (const call of attempt.calls.slice(0, 4)) {
          yield { type: "tool", name: call.name };
          let response: Record<string, unknown>;
          try {
            response = await options.runTool(call);
          } catch (error) {
            console.warn("[7ai] look-up failed", { tool: call.name, error: error instanceof Error ? error.message : "unknown" });
            response = { error: "The look-up failed. Tell the person you could not search just now." };
          }
          answers.push({ functionResponse: { name: call.name, response } });
        }
        contents.push({ role: "user", parts: answers });
        continue;
      }

      if (!progress.text) {
        // An empty answer: refused for safety, or the model gave up. Another
        // model will refuse a blocked question the same way.
        if (attempt.blocked || ["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "IMAGE_SAFETY"].includes(attempt.finish ?? "")) {
          yield { type: "error", code: "blocked", detail: `${model} ${attempt.blocked ?? attempt.finish}` };
          return;
        }
        if (round === 0 && !last) continue models;
        yield { type: "error", code: "unavailable", detail: `${model} empty ${attempt.finish ?? ""}` };
        return;
      }
      yield { type: "done", finish: attempt.finish };
      return;
    }
    // Still looking things up after the last round (should not happen: it has no tools then).
    if (progress.text) {
      yield { type: "done", finish: "TOOLS" };
      return;
    }
    yield { type: "error", code: "unavailable", detail: `${model} tools` };
    return;
  }
}

/** Sends one request and streams its text out as it comes. */
async function* request(options: StreamOptions, model: string, body: string, progress: { text: boolean }): AsyncGenerator<GeminiEvent, Attempt, undefined> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  options.signal.addEventListener("abort", abort, { once: true });
  let timer = setTimeout(abort, START_TIMEOUT_MS);
  const touch = () => {
    clearTimeout(timer);
    timer = setTimeout(abort, IDLE_TIMEOUT_MS);
  };

  try {
    let response: Response;
    try {
      response = await fetch(`${endpointFor(options.apiKey)}/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": options.apiKey },
        body,
        signal: controller.signal,
        cache: "no-store",
      });
    } catch (error) {
      if (options.signal.aborted) return { kind: "aborted" };
      console.warn("[7ai] model unreachable", { model, error: error instanceof Error ? error.name : "unknown" });
      return { kind: "broken" };
    }

    if (!response.ok || !response.body) {
      const detail = (await response.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 300);
      return { kind: "refused", status: response.status, detail };
    }

    touch();
    const parser = createSseParser();
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    const seen = { finish: null as string | null, blocked: null as string | null, announced: false };
    const calls: GeminiCall[] = [];
    const parts: Part[] = [];

    const handle = function* (payloads: string[]): Generator<GeminiEvent> {
      for (const payload of payloads) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(payload);
        } catch {
          continue;
        }
        const chunk = readChunk(parsed);
        if (chunk.blocked) seen.blocked = chunk.blocked;
        if (chunk.finish) seen.finish = chunk.finish;
        calls.push(...chunk.calls);
        parts.push(...chunk.parts);
        if (chunk.text) {
          parts.push({ text: chunk.text });
          if (!seen.announced) {
            seen.announced = true;
            yield { type: "model", model };
          }
          progress.text = true;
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
      if (options.signal.aborted) return { kind: "aborted" };
      console.warn("[7ai] answer cut off", { model, sent: progress.text, error: error instanceof Error ? error.name : "unknown" });
      return { kind: "broken" };
    } finally {
      reader.releaseLock();
    }
    return { kind: "ok", calls, parts: mergeText(parts), finish: seen.finish, blocked: seen.blocked };
  } finally {
    clearTimeout(timer);
    options.signal.removeEventListener("abort", abort);
  }
}

/** Neighbouring pieces of plain text joined into one part; the other parts kept as they came. */
function mergeText(parts: Part[]): Part[] {
  const out: Part[] = [];
  for (const part of parts) {
    const plain = Object.keys(part).length === 1 && typeof part.text === "string";
    const previous = out.at(-1);
    if (plain && part.text === "") continue;
    if (plain && previous && Object.keys(previous).length === 1 && typeof previous.text === "string") {
      out[out.length - 1] = { text: `${previous.text}${part.text as string}` };
    } else {
      out.push(part);
    }
  }
  return out.length > 0 ? out : [{ text: "" }];
}
