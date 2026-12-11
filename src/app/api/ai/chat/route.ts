import { NextResponse } from "next/server";
import { z } from "zod";
import { loadAiContext } from "@/features/ai/context";
import { streamGemini, type GeminiTurn } from "@/lib/ai/gemini";
import { buildSystemPrompt } from "@/lib/ai/prompt";
import { parseModelList } from "@/lib/ai/stream";
import { getAccess } from "@/lib/auth/access";
import { serverEnv } from "@/lib/env.server";
import { LOCALES } from "@/lib/i18n/text";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * 7AI's answers. The browser sends the conversation (it is kept on the
 * person's device, not here); the server adds who is asking and their own
 * marks, asks Gemini, and streams the answer back as lines of JSON:
 *   {"t":"start","left":57}   questions left today
 *   {"t":"delta","text":"…"}  the next piece of the answer
 *   {"t":"done"}              finished
 *   {"t":"error","code":"…"}  stopped: unavailable | blocked | interrupted | config
 * The key stays on the server, and the model's name never leaves it.
 */

const DEFAULT_DAILY_LIMIT = 60;
const MAX_TURNS = 24;
const MAX_HISTORY_CHARS = 40_000;

const bodySchema = z.object({
  locale: z.enum(LOCALES).catch("tg"),
  messages: z
    .array(z.object({ role: z.enum(["user", "model"]), text: z.string().trim().min(1).max(12_000) }))
    .min(1)
    .max(80),
});

const fail = (status: number, error: string) =>
  NextResponse.json({ error }, { status, headers: { "Cache-Control": "no-store" } });

/** A browser page on another site may not use the visitor's session here. */
function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? new URL(request.url).host;
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** The latest turns that fit, starting with a question, the last one being the new question. */
function history(messages: GeminiTurn[]): GeminiTurn[] {
  const kept: GeminiTurn[] = [];
  let size = 0;
  for (let i = messages.length - 1; i >= 0 && kept.length < MAX_TURNS; i--) {
    const turn = messages[i]!;
    size += turn.text.length;
    if (size > MAX_HISTORY_CHARS && kept.length > 0) break;
    kept.unshift(turn);
  }
  while (kept.length > 0 && kept[0]!.role !== "user") kept.shift();
  return kept;
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return fail(403, "forbidden");

  const access = await getAccess();
  if (!access) return fail(401, "unauthorized");
  if (!access.isActive || access.status === "blocked" || access.status === "pending" || access.status === "rejected") {
    return fail(403, "forbidden");
  }

  let parsed: z.infer<typeof bodySchema>;
  try {
    const result = bodySchema.safeParse(await request.json());
    if (!result.success) return fail(400, "bad_request");
    parsed = result.data;
  } catch {
    return fail(400, "bad_request");
  }
  const turns = history(parsed.messages);
  if (turns.length === 0 || turns.at(-1)!.role !== "user") return fail(400, "bad_request");

  const apiKey = serverEnv.GEMINI_API_KEY;
  if (!apiKey) return fail(503, "not_configured");

  // One question counted per request, before the model is asked.
  const limit = serverEnv.AI_DAILY_LIMIT ?? DEFAULT_DAILY_LIMIT;
  let left: number | null = null;
  const supabase = await createClient();
  const { data: turn, error: turnError } = await supabase.rpc("ai_take_turn", { p_daily_limit: limit });
  if (turnError) {
    // The counter missing (a database not yet migrated) must not take the
    // assistant down; anything else is refused rather than left uncounted.
    if (turnError.code !== "PGRST202" && turnError.code !== "42883") {
      console.error("[7ai] counter failed", { code: turnError.code, message: turnError.message });
      return fail(503, "unavailable");
    }
    console.warn("[7ai] daily counter not installed; answering without a limit");
  } else if (typeof turn === "number") {
    if (turn < 0) return fail(429, "limit");
    left = turn;
  }

  const context = await loadAiContext(access, parsed.locale);
  const timezone = access.school?.timezone || "Asia/Dushanbe";
  let today: string;
  try {
    today = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  } catch {
    today = new Date().toISOString().slice(0, 10);
  }
  const system = buildSystemPrompt({
    schoolName: access.school?.shortName || "МТМУ №7",
    schoolFullName: access.school?.fullName || access.school?.shortName || "МТМУ №7",
    firstName: access.firstName,
    viewer: context.viewer,
    locale: parsed.locale,
    today,
    data: context.data,
  });

  const abort = new AbortController();
  request.signal.addEventListener("abort", () => abort.abort(), { once: true });
  const encoder = new TextEncoder();
  const events = streamGemini({ apiKey, models: parseModelList(serverEnv.GEMINI_MODELS), system, turns, signal: abort.signal });

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: Record<string, unknown>) => controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      send({ t: "start", left });
      try {
        for await (const event of events) {
          if (event.type === "text") send({ t: "delta", text: event.text });
          else if (event.type === "done") send({ t: "done" });
          else if (event.type === "error") {
            if (event.code === "config") console.error("[7ai] the Gemini key was refused; check GEMINI_API_KEY");
            send({ t: "error", code: event.code === "config" ? "unavailable" : event.code });
          }
        }
      } catch (error) {
        if (!abort.signal.aborted) {
          console.error("[7ai] stream failed", { message: error instanceof Error ? error.message : String(error) });
          send({ t: "error", code: "unavailable" });
        }
      } finally {
        try {
          controller.close();
        } catch {
          // The reader has already gone.
        }
      }
    },
    cancel() {
      abort.abort();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
