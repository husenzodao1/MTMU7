import { NextResponse } from "next/server";
import { z } from "zod";
import { loadAiContext } from "@/features/ai/context";
import { AI_TOOLS, runAiTool } from "@/features/ai/tools";
import { streamGemini, type GeminiTurn } from "@/lib/ai/gemini";
import { buildSystemPrompt } from "@/lib/ai/prompt";
import { parseModelList } from "@/lib/ai/stream";
import { getAccess } from "@/lib/auth/access";
import { serverEnv } from "@/lib/env.server";
import { LOCALES } from "@/lib/i18n/text";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * 7AI's answers. The browser sends the conversation (it is kept on the
 * person's device, not here); the server adds who is asking and their own
 * marks, asks Gemini, and streams the answer back as lines of JSON:
 *   {"t":"start","left":57}   questions left today
 *   {"t":"tool"}              looking something up on the portal first
 *   {"t":"delta","text":"…"}  the next piece of the answer
 *   {"t":"done"}              finished
 *   {"t":"error","code":"…"}  stopped: unavailable | blocked | interrupted | config
 * The key stays on the server, and the model's name never leaves it.
 */

const DEFAULT_DAILY_LIMIT = 60;
const MAX_TURNS = 24;
const MAX_HISTORY_CHARS = 40_000;
/** A photo, already made small on the device: about 2 MB of base64 at most. */
const MAX_IMAGE_CHARS = 2_800_000;

const imageSchema = z.object({
  mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]),
  data: z.string().min(16).max(MAX_IMAGE_CHARS).regex(/^[A-Za-z0-9+/]+={0,2}$/),
});

const bodySchema = z.object({
  locale: z.enum(LOCALES).catch("tg"),
  messages: z
    .array(
      z
        .object({
          role: z.enum(["user", "model"]),
          text: z.string().trim().max(12_000),
          images: z.array(imageSchema).max(3).optional(),
        })
        .refine((m) => m.text.length > 0 || (m.role === "user" && (m.images?.length ?? 0) > 0))
    )
    .min(1)
    .max(80),
});

const fail = (status: number, error: string, reason?: string) => {
  // Why a question was turned away, without a word of it, so the logs show it.
  console.warn("[7ai] refused", { status, error, reason: reason ?? error });
  return NextResponse.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
};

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
    // Photos go with the newest question only; earlier ones are words by then.
    const turn = i === messages.length - 1 ? messages[i]! : { role: messages[i]!.role, text: messages[i]!.text || "(photo)" };
    size += turn.text.length;
    if (size > MAX_HISTORY_CHARS && kept.length > 0) break;
    kept.unshift(turn);
  }
  while (kept.length > 0 && kept[0]!.role !== "user") kept.shift();
  return kept;
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return fail(403, "forbidden", "origin");

  const access = await getAccess();
  if (!access) return fail(401, "unauthorized", "no session");
  if (!access.isActive || access.status === "blocked" || access.status === "pending" || access.status === "rejected") {
    return fail(403, "forbidden", `account ${access.status}${access.isActive ? "" : " inactive"}`);
  }

  let parsed: z.infer<typeof bodySchema>;
  try {
    const result = bodySchema.safeParse(await request.json());
    if (!result.success) return fail(400, "bad_request", `body: ${result.error.issues[0]?.path.join(".") ?? "?"}`);
    parsed = result.data;
  } catch {
    return fail(400, "bad_request", "body not json");
  }
  const turns = history(parsed.messages);
  if (turns.length === 0 || turns.at(-1)!.role !== "user") return fail(400, "bad_request", "no question");

  const apiKey = serverEnv.GEMINI_API_KEY;
  if (!apiKey) {
    // Present but unreadable means the value's format, not its absence.
    return fail(503, "not_configured", process.env.GEMINI_API_KEY ? "key format not recognised" : "key missing");
  }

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
      return fail(503, "unavailable", "counter");
    }
    console.warn("[7ai] daily counter not installed; answering without a limit");
  } else if (typeof turn === "number") {
    if (turn < 0) return fail(429, "limit", "daily limit");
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

  // Stopped only when the reader goes away (cancel below). The request's own
  // signal is not used: on some hosts it fires as soon as the body is read,
  // which ended every answer before it began.
  const abort = new AbortController();
  const encoder = new TextEncoder();
  const began = Date.now();
  const events = streamGemini({
    apiKey,
    models: parseModelList(serverEnv.GEMINI_MODELS),
    system,
    turns,
    signal: abort.signal,
    tools: AI_TOOLS,
    runTool: runAiTool,
  });

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: Record<string, unknown>) => {
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          // The reader has gone.
        }
      };
      send({ t: "start", left });
      // How it went, without a word of the question or the answer.
      const outcome = { model: "", chars: 0, tools: 0, end: "none", firstMs: 0 };
      try {
        for await (const event of events) {
          if (event.type === "model") outcome.model = event.model;
          else if (event.type === "tool") {
            outcome.tools += 1;
            send({ t: "tool" });
          } else if (event.type === "text") {
            if (!outcome.firstMs) outcome.firstMs = Date.now() - began;
            outcome.chars += event.text.length;
            send({ t: "delta", text: event.text });
          } else if (event.type === "done") {
            outcome.end = "done";
            send({ t: "done" });
          } else if (event.type === "error") {
            outcome.end = `error:${event.code}${event.detail ? ` (${event.detail})` : ""}`;
            if (event.code === "config") console.error("[7ai] the Gemini key was refused; check GEMINI_API_KEY");
            send({ t: "error", code: event.code === "config" ? "unavailable" : event.code });
          }
        }
        if (outcome.end === "none" && !abort.signal.aborted) {
          outcome.end = "error:empty";
          send({ t: "error", code: "unavailable" });
        }
      } catch (error) {
        if (!abort.signal.aborted) {
          outcome.end = "error:thrown";
          console.error("[7ai] stream failed", { message: error instanceof Error ? error.message : String(error) });
          send({ t: "error", code: "unavailable" });
        }
      } finally {
        if (abort.signal.aborted && outcome.end === "none") outcome.end = "stopped";
        const line = { ...outcome, ms: Date.now() - began, images: turns.at(-1)?.images?.length ?? 0 };
        if (outcome.end.startsWith("error")) console.warn("[7ai] answer", line);
        else console.info("[7ai] answer", line);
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
