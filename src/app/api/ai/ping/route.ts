import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { AI_TOOLS } from "@/features/ai/tools";
import { streamGemini } from "@/lib/ai/gemini";
import { parseModelList } from "@/lib/ai/stream";
import { serverEnv } from "@/lib/env.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * TEMPORARY: checks from the live server that the Gemini key works, then is
 * removed. Needs a one-off token; answers with the key's shape (never the
 * key), the models Google lists for it, and one short test answer.
 */
const TOKEN_SHA256 = "94a8d0dd7ed80fbc4d1260e121268e251b4c80a473a877a59b88478c3607d451";

function allowed(token: string | null): boolean {
  if (!token) return false;
  const given = createHash("sha256").update(token).digest();
  const expected = Buffer.from(TOKEN_SHA256, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function shape(raw: string | undefined) {
  if (!raw) return { present: false };
  return {
    present: true,
    length: raw.length,
    hasAIza: raw.includes("AIza"),
    hasAQdot: raw.includes("AQ."),
    hasSpace: /\s/.test(raw.trim()),
    hasNewline: /[\r\n]/.test(raw),
    hasQuote: /["'`]/.test(raw),
    hasEquals: raw.includes("="),
    hasColon: raw.includes(":"),
    otherChars: /[^A-Za-z0-9._\-\s"'`=:]/.test(raw),
    segments: raw.trim().split(/\s+/).map((part) => part.length),
    edgeSpace: raw !== raw.trim(),
    readLength: serverEnv.GEMINI_API_KEY?.length ?? 0,
  };
}

export async function GET(request: Request) {
  if (!allowed(new URL(request.url).searchParams.get("t"))) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  const result: Record<string, unknown> = { key: shape(process.env.GEMINI_API_KEY) };
  const apiKey = serverEnv.GEMINI_API_KEY;
  if (!apiKey) return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });

  try {
    const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", {
      headers: { "x-goog-api-key": apiKey },
      signal: AbortSignal.timeout(15_000),
    });
    const body = await response.text();
    if (response.ok) {
      const names = ((JSON.parse(body) as { models?: { name?: string }[] }).models ?? [])
        .map((m) => m.name ?? "")
        .filter((n) => n.includes("gemini") && n.includes("flash"));
      result.list = { status: response.status, flash: names.slice(0, 40) };
    } else {
      result.list = { status: response.status, error: body.replace(/\s+/g, " ").slice(0, 400) };
    }
  } catch (error) {
    result.list = { failed: error instanceof Error ? error.message : String(error) };
  }

  const vertex: unknown[] = [];
  for (const model of ["gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite", "gemini-3-flash-preview"]) {
    try {
      const response = await fetch(`https://aiplatform.googleapis.com/v1/publishers/google/models/${model}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "Reply with OK 7." }] }] }),
        signal: AbortSignal.timeout(20_000),
      });
      vertex.push({ model, status: response.status, body: (await response.text()).replace(/\s+/g, " ").slice(0, 220) });
    } catch (error) {
      vertex.push({ model, failed: error instanceof Error ? error.message : String(error) });
    }
  }
  result.vertex = vertex;

  // The same key passed other ways, in case the header form is the problem.
  const ways: unknown[] = [];
  const body = JSON.stringify({ contents: [{ role: "user", parts: [{ text: "Reply with OK 7." }] }] });
  const tries: { name: string; url: string; headers: Record<string, string> }[] = [
    { name: "gl-query", url: `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`, headers: {} },
    { name: "gl-bearer", url: "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent", headers: { authorization: `Bearer ${apiKey}` } },
    { name: "vx-query", url: `https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`, headers: {} },
    { name: "vx-bearer", url: "https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-flash:generateContent", headers: { authorization: `Bearer ${apiKey}` } },
  ];
  for (const attempt of tries) {
    try {
      const response = await fetch(attempt.url, {
        method: "POST",
        headers: { "content-type": "application/json", ...attempt.headers },
        body,
        signal: AbortSignal.timeout(20_000),
      });
      ways.push({ way: attempt.name, status: response.status, body: (await response.text()).replace(/\s+/g, " ").slice(0, 260) });
    } catch (error) {
      ways.push({ way: attempt.name, failed: error instanceof Error ? error.message : String(error) });
    }
  }
  result.ways = ways;

  const began = Date.now();
  const events: unknown[] = [];
  let text = "";
  try {
    for await (const event of streamGemini({
      apiKey,
      models: parseModelList(serverEnv.GEMINI_MODELS),
      system: "Answer in one short sentence.",
      turns: [{ role: "user", text: "Salom! Reply with the word OK and the number 7." }],
      signal: AbortSignal.timeout(45_000),
    })) {
      if (event.type === "text") text += event.text;
      else events.push({ ...event, ms: Date.now() - began });
    }
  } catch (error) {
    events.push({ thrown: error instanceof Error ? error.message : String(error) });
  }
  result.answer = { text: text.slice(0, 300), events, ms: Date.now() - began };

  // The chat's own request shape: with the look-up tool on offer.
  const began2 = Date.now();
  const events2: unknown[] = [];
  let text2 = "";
  try {
    for await (const event of streamGemini({
      apiKey,
      models: parseModelList(serverEnv.GEMINI_MODELS),
      system: "You are 7AI, a study assistant. Answer briefly in Tajik.",
      turns: [{ role: "user", text: "Салом! Ту кистӣ?" }],
      signal: AbortSignal.timeout(45_000),
      tools: AI_TOOLS,
      runTool: async () => ({ results: [] }),
    })) {
      if (event.type === "text") text2 += event.text;
      else events2.push({ ...event, ms: Date.now() - began2 });
    }
  } catch (error) {
    events2.push({ thrown: error instanceof Error ? error.message : String(error) });
  }
  result.chat = { text: text2.slice(0, 400), events: events2, ms: Date.now() - began2 };
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}
