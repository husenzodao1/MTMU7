import "server-only";
import { z } from "zod";

const serverSchema = z.object({
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(20).optional(),
  DEFAULT_SCHOOL_SLUG: z
    .string()
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
    .optional(),
  CRON_SECRET: z.string().min(32).optional(),
  // Lets the sign-in action turn the login the school issued into the address
  // Supabase signs people in by. Without it nobody can sign in by login — see
  // public.login_lookup in migration 00045 for why the mapping is gated at all.
  LOGIN_LOOKUP_SECRET: z.string().min(32).optional(),
  // The parents' bot. Without a token there is no bot: every route that needs
  // one refuses rather than half-working, and the portal is unaffected.
  TELEGRAM_BOT_TOKEN: z
    .string()
    .regex(/^\d{6,}:[A-Za-z0-9_-]{30,}$/, "expected a token of the form 123456:ABC-DEF…")
    .optional(),
  // Telegram echoes this in X-Telegram-Bot-Api-Secret-Token on every update, so
  // the webhook can tell Telegram apart from anybody who found the URL.
  TELEGRAM_WEBHOOK_SECRET: z.string().min(32).optional(),
  // The channel a parent must be following before the bot will talk to them.
  TELEGRAM_CHANNEL: z.string().regex(/^@[A-Za-z0-9_]{4,64}$/).optional(),
  // Web Push. The private half of the VAPID pair signs every push the portal
  // sends; the public half is NEXT_PUBLIC_VAPID_PUBLIC_KEY. Without both there
  // is no push, and chat carries on exactly as before. A malformed value is
  // treated as absent rather than refused: a pasted key with a stray space
  // must switch push off, not take the whole portal down at start-up.
  VAPID_PRIVATE_KEY: z.string().regex(/^[A-Za-z0-9_-]{40,50}$/).optional().catch(undefined),
  // Who the push services should write to if this sender misbehaves.
  VAPID_SUBJECT: z.string().regex(/^(mailto:|https:\/\/)\S+$/).optional().catch(undefined),
  // The phone app's notifications: a Firebase service account's JSON key, as
  // it downloads or base64-encoded. Absent or unreadable means the app simply
  // gets no pushes; nothing else is affected.
  FIREBASE_SERVICE_ACCOUNT: z.string().min(100).optional().catch(undefined),
  // 7AI, the study assistant. Its Google Gemini key, read here on the server
  // and never sent to a browser. Without it the assistant's page says it is
  // not set up yet; nothing else is affected.
  // Pasted keys sometimes keep their quotes, and newer Google keys have a dot
  // in them ("AQ.…"), so both are accepted rather than silently dropped.
  GEMINI_API_KEY: z
    .string()
    .transform((value) => readGeminiKey(value))
    .pipe(z.string().regex(/^[A-Za-z0-9._-]{20,300}$/))
    .optional()
    .catch(undefined),
  // Optional: the models to try, in order, comma-separated (lib/ai/stream.ts).
  GEMINI_MODELS: z.string().max(500).optional().catch(undefined),
  // Optional: how many questions one person may ask 7AI in a day.
  AI_DAILY_LIMIT: z.coerce.number().int().min(1).max(10_000).optional().catch(undefined),
});

/**
 * The Gemini key out of whatever was pasted: a bare key, one in quotes, or a
 * line like `GEMINI_API_KEY=AIza…` or `key: "AIza…"` copied whole. Google's
 * keys look like `AIza` + 35 characters, or newer ones `AQ.` + more, and
 * never contain spaces, so any that crept in are dropped.
 */
export function readGeminiKey(input: string): string {
  // A key never has spaces in it; one that does was split when pasted.
  const raw = input.replace(/^\s*[A-Z_]*API_KEY\s*[=:]\s*/, "").replace(/\s+/g, "");
  const classic = raw.match(/AIza[0-9A-Za-z_-]{30,}/);
  if (classic) return classic[0];
  const dotted = raw.match(/AQ\.[0-9A-Za-z._-]{20,}/);
  if (dotted) return dotted[0];
  return raw.trim().replace(/^(["'])(.*)\1$/, "$2").trim();
}

/** Server-only configuration. Never import from client components. */
export const serverEnv = serverSchema.parse({
  SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY || undefined,
  DEFAULT_SCHOOL_SLUG: process.env.DEFAULT_SCHOOL_SLUG || undefined,
  CRON_SECRET: process.env.CRON_SECRET || undefined,
  LOGIN_LOOKUP_SECRET: process.env.LOGIN_LOOKUP_SECRET || undefined,
  TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN || undefined,
  TELEGRAM_WEBHOOK_SECRET: process.env.TELEGRAM_WEBHOOK_SECRET || undefined,
  TELEGRAM_CHANNEL: process.env.TELEGRAM_CHANNEL || undefined,
  VAPID_PRIVATE_KEY: process.env.VAPID_PRIVATE_KEY || undefined,
  VAPID_SUBJECT: process.env.VAPID_SUBJECT || undefined,
  FIREBASE_SERVICE_ACCOUNT: process.env.FIREBASE_SERVICE_ACCOUNT || undefined,
  GEMINI_API_KEY: process.env.GEMINI_API_KEY || undefined,
  GEMINI_MODELS: process.env.GEMINI_MODELS || undefined,
  AI_DAILY_LIMIT: process.env.AI_DAILY_LIMIT || undefined,
});

/** The channel the school publishes to, and the bot insists on. */
export const TELEGRAM_CHANNEL = serverEnv.TELEGRAM_CHANNEL ?? "@istaravshan_schools";
