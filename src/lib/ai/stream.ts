/**
 * The pieces of 7AI's conversation with Gemini that are plain logic: which
 * models to try and when to move on to the next, reading Google's
 * server-sent events, and separating an answer from the follow-up questions
 * the model appends to it. No imports, so the unit tests load it as it is.
 */

/**
 * Tried in order. When one is overloaded, rate-limited or gone, the next one
 * answers. GEMINI_MODELS overrides the list with comma-separated names.
 */
export const DEFAULT_MODELS = ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash", "gemini-3.5-flash-lite"] as const;

const MODEL_NAME = /^[a-z0-9][a-z0-9.-]{2,60}$/;

export function parseModelList(raw: string | undefined): string[] {
  const named = (raw ?? "")
    .split(",")
    .map((name) => name.trim().replace(/^models\//, ""))
    .filter((name) => MODEL_NAME.test(name));
  const unique = [...new Set(named)];
  return unique.length > 0 ? unique.slice(0, 6) : [...DEFAULT_MODELS];
}

/**
 * Whether a refusal from one model is worth trying the next one for.
 * Overloaded (503), rate-limited or out of quota (429), a server fault (5xx)
 * or a model that no longer exists (404) — yes. A bad key (401, 403) or a
 * request the API refuses (400) would fail the same way on every model.
 */
export function shouldFallBack(status: number): boolean {
  return status === 404 || status === 408 || status === 429 || (status >= 500 && status <= 599);
}

/** Splits a stream of server-sent events into the payload of each `data:` line. */
export function createSseParser() {
  let buffer = "";
  const take = (final: boolean): string[] => {
    const out: string[] = [];
    buffer = buffer.replace(/\r\n?/g, "\n");
    let cut = buffer.indexOf("\n\n");
    while (cut >= 0) {
      out.push(...eventData(buffer.slice(0, cut)));
      buffer = buffer.slice(cut + 2);
      cut = buffer.indexOf("\n\n");
    }
    if (final && buffer.trim()) {
      out.push(...eventData(buffer));
      buffer = "";
    }
    return out;
  };
  return {
    push(chunk: string): string[] {
      buffer += chunk;
      return take(false);
    },
    flush(): string[] {
      return take(true);
    },
  };
}

function eventData(event: string): string[] {
  const data = event
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).replace(/^ /, ""));
  return data.length > 0 ? [data.join("\n")] : [];
}

export interface GeminiCall {
  name: string;
  args: Record<string, unknown>;
}

export interface GeminiChunk {
  text: string;
  /** Why the model stopped, once it has. */
  finish: string | null;
  /** Set when Google refused the question outright. */
  blocked: string | null;
  /** Tools the model asks to run before it answers. */
  calls: GeminiCall[];
  /**
   * Every part of the model's turn except plain text, as Google sent it
   * (tool calls with their thought signatures). A turn that called a tool is
   * sent back with these unchanged, or Gemini 3 refuses the next request.
   */
  parts: Record<string, unknown>[];
}

/** The text in one streamed response, without the model's private reasoning. */
export function readChunk(payload: unknown): GeminiChunk {
  const chunk: GeminiChunk = { text: "", finish: null, blocked: null, calls: [], parts: [] };
  if (!payload || typeof payload !== "object") return chunk;
  const body = payload as {
    candidates?: { content?: { parts?: Record<string, unknown>[] }; finishReason?: unknown }[];
    promptFeedback?: { blockReason?: unknown };
  };
  const reason = body.promptFeedback?.blockReason;
  if (typeof reason === "string" && reason) chunk.blocked = reason;
  const candidate = body.candidates?.[0];
  if (candidate) {
    for (const part of candidate.content?.parts ?? []) {
      if (!part || typeof part !== "object") continue;
      const call = part.functionCall as { name?: unknown; args?: unknown } | undefined;
      if (call && typeof call === "object" && typeof call.name === "string") {
        const args = call.args && typeof call.args === "object" && !Array.isArray(call.args) ? (call.args as Record<string, unknown>) : {};
        chunk.calls.push({ name: call.name, args });
        chunk.parts.push(part);
        continue;
      }
      if (part.thought === true) continue;
      if (typeof part.text === "string") {
        chunk.text += part.text;
        // A signature can ride on a text part; it is kept for a turn that calls a tool.
        if (typeof part.thoughtSignature === "string") chunk.parts.push({ text: "", thoughtSignature: part.thoughtSignature });
      }
    }
    if (typeof candidate.finishReason === "string") chunk.finish = candidate.finishReason;
  }
  return chunk;
}

/**
 * How much the model thinks before it answers. Gemini 3 thinks at "medium"
 * unless told otherwise, which for a chat means a long silence before the
 * first word; "low" starts at once. 2.5 Flash takes a budget instead.
 */
export function thinkingFor(model: string): Record<string, unknown> | null {
  const version = /^gemini-(\d+)(?:\.(\d+))?/.exec(model);
  if (!version) return null;
  const major = Number(version[1]);
  if (major >= 3) return { thinkingLevel: "low" };
  if (major === 2 && Number(version[2] ?? 0) >= 5) return /lite/.test(model) ? null : { thinkingBudget: 512 };
  return null;
}

/* --------------------------------------------------------------- follow-ups */

/** The model ends each answer with this line, then a JSON list of follow-up questions. */
export const FOLLOWUPS_MARKER = "<<<FOLLOWUPS>>>";

export interface SplitAnswer {
  body: string;
  followups: string[];
}

/**
 * The answer as the reader sees it, and the follow-ups to offer under it.
 * While the answer is still arriving, a marker that has only half arrived is
 * kept out of sight too, so "<<<FOLL" never flashes at the end of a reply.
 */
export function splitFollowups(text: string): SplitAnswer {
  const at = text.indexOf(FOLLOWUPS_MARKER);
  if (at < 0) {
    let body = text;
    for (let n = Math.min(FOLLOWUPS_MARKER.length - 1, body.length); n >= 3; n--) {
      if (body.endsWith(FOLLOWUPS_MARKER.slice(0, n))) {
        body = body.slice(0, -n);
        break;
      }
    }
    return { body: body.trimEnd(), followups: [] };
  }
  return { body: text.slice(0, at).trimEnd(), followups: parseFollowups(text.slice(at + FOLLOWUPS_MARKER.length)) };
}

export function parseFollowups(raw: string): string[] {
  const start = raw.indexOf("[");
  const end = raw.lastIndexOf("]");
  if (start < 0 || end <= start) return [];
  try {
    const list: unknown = JSON.parse(raw.slice(start, end + 1));
    if (!Array.isArray(list)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of list) {
      if (typeof item !== "string") continue;
      const question = item.replace(/\s+/g, " ").trim();
      if (!question || question.length > 140 || seen.has(question)) continue;
      seen.add(question);
      out.push(question);
      if (out.length === 3) break;
    }
    return out;
  } catch {
    return [];
  }
}
