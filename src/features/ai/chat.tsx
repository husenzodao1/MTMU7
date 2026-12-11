"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ArrowUp, Check, Copy, RotateCcw, Sparkles, Square, SquarePen, ThumbsDown, ThumbsUp } from "lucide-react";
import { splitFollowups } from "@/lib/ai/stream";
import { cn } from "@/lib/utils/cn";
import { MarkdownView } from "./markdown-view";

/*
 * The chat with 7AI. The talk is kept on this device only (localStorage, one
 * key per person, emptied on sign-out by lib/kept-pages); every question goes
 * to /api/ai/chat, which answers in lines of JSON as the reply is written.
 */

type Role = "user" | "model";
type ErrorCode = "not_configured" | "limit" | "unavailable" | "blocked" | "interrupted" | "network" | "signin" | "generic";

interface Message {
  id: string;
  role: Role;
  /** What was written: the question, or the answer as it came, follow-ups and all. */
  text: string;
  rating?: "up" | "down";
  error?: ErrorCode;
}

const KEEP = 40;
const MAX_INPUT = 12000;

function newId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }
}

function storageKey(userId: string): string {
  return `7ai:v1:${userId}`;
}

function readKept(userId: string): Message[] {
  try {
    const raw = window.localStorage.getItem(storageKey(userId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((m): m is Message =>
        typeof m === "object" && m !== null &&
        typeof (m as Message).id === "string" &&
        ((m as Message).role === "user" || (m as Message).role === "model") &&
        typeof (m as Message).text === "string")
      .slice(-KEEP);
  } catch {
    return [];
  }
}

function keep(userId: string, messages: Message[]): void {
  try {
    const key = storageKey(userId);
    const kept = messages.filter((m) => m.text.trim().length > 0 || m.error).slice(-KEEP);
    if (kept.length === 0) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(kept));
  } catch {
    // A full or closed storage: the talk lasts as long as the page.
  }
}

/** The talk as the server takes it: questions and answers in turn, nothing that failed. */
function historyOf(messages: Message[]): Array<{ role: Role; text: string }> {
  const turns: Array<{ role: Role; text: string }> = [];
  for (const message of messages) {
    const text = message.role === "model" ? splitFollowups(message.text).body : message.text.trim();
    if (!text) continue;
    const last = turns.at(-1);
    if (last && last.role === message.role) last.text = `${last.text}\n\n${text}`.slice(0, MAX_INPUT);
    else turns.push({ role: message.role, text: text.slice(0, MAX_INPUT) });
  }
  while (turns.length > 0 && turns[0]?.role !== "user") turns.shift();
  return turns;
}

function errorFromStatus(status: number, code: unknown): ErrorCode {
  if (code === "not_configured") return "not_configured";
  if (code === "limit" || status === 429) return "limit";
  if (status === 401) return "signin";
  if (code === "unavailable" || status >= 500) return "unavailable";
  return "generic";
}

export function AiChat({ userId, firstName, suggestions }: { userId: string; firstName: string; suggestions: string[] }) {
  const t = useTranslations("portal.ai");
  const locale = useLocale();
  const [messages, setMessages] = useState<Message[]>([]);
  const [ready, setReady] = useState(false);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const followRef = useRef(true);

  // The talk kept on this device, read once the page is in place (the server has none of it).
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      setMessages(readKept(userId));
      setReady(true);
    });
    return () => cancelAnimationFrame(frame);
  }, [userId]);

  useEffect(() => {
    if (ready && !busy) keep(userId, messages);
  }, [ready, busy, messages, userId]);

  useEffect(() => () => abortRef.current?.abort(), []);

  // Follows the answer down as it is written, unless the reader has scrolled up to read.
  useEffect(() => {
    const onScroll = () => {
      const bottom = document.documentElement.scrollHeight - window.innerHeight - window.scrollY;
      followRef.current = bottom < 160;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  useEffect(() => {
    if (busy && followRef.current) endRef.current?.scrollIntoView({ block: "end" });
  }, [messages, busy]);

  const resize = useCallback(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 192)}px`;
  }, []);
  useEffect(resize, [input, resize]);

  const run = useCallback(
    async (thread: Message[]) => {
      const answer: Message = { id: newId(), role: "model", text: "" };
      setMessages([...thread, answer]);
      setBusy(true);
      followRef.current = true;
      requestAnimationFrame(() => endRef.current?.scrollIntoView({ block: "end", behavior: "smooth" }));

      const controller = new AbortController();
      abortRef.current = controller;
      let raw = "";
      let frame = 0;
      const update = (patch: Partial<Message>) =>
        setMessages((list) => list.map((m) => (m.id === answer.id ? { ...m, ...patch } : m)));
      const flush = () => {
        frame = 0;
        update({ text: raw });
      };

      try {
        const response = await fetch("/api/ai/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ locale, messages: historyOf(thread) }),
          signal: controller.signal,
        });
        if (!response.ok || !response.body) {
          const body: unknown = await response.json().catch(() => null);
          update({ error: errorFromStatus(response.status, (body as { error?: unknown } | null)?.error) });
          return;
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let finished = false;
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let at: number;
          while ((at = buffer.indexOf("\n")) >= 0) {
            const line = buffer.slice(0, at).trim();
            buffer = buffer.slice(at + 1);
            if (!line) continue;
            let event: { t?: string; text?: string; code?: string };
            try {
              event = JSON.parse(line) as typeof event;
            } catch {
              continue;
            }
            if (event.t === "delta" && typeof event.text === "string") {
              raw += event.text;
              if (!frame) frame = requestAnimationFrame(flush);
            } else if (event.t === "done") {
              finished = true;
            } else if (event.t === "error") {
              finished = true;
              const code: ErrorCode = event.code === "blocked" ? "blocked" : event.code === "interrupted" ? "interrupted" : "unavailable";
              if (frame) cancelAnimationFrame(frame);
              frame = 0;
              update({ text: raw, error: raw ? "interrupted" : code });
            }
          }
        }
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        update({ text: raw, ...(finished || raw ? {} : { error: "unavailable" as const }) });
      } catch (error) {
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        const stopped = error instanceof DOMException && error.name === "AbortError";
        update({ text: raw, ...(stopped ? {} : { error: raw ? ("interrupted" as const) : ("network" as const) }) });
      } finally {
        abortRef.current = null;
        setBusy(false);
      }
    },
    [locale],
  );

  const ask = useCallback(
    (question: string) => {
      const text = question.trim().slice(0, MAX_INPUT);
      if (!text || busy) return;
      const thread = [...messages, { id: newId(), role: "user" as const, text }];
      setInput("");
      void run(thread);
    },
    [busy, messages, run],
  );

  const regenerate = useCallback(() => {
    if (busy) return;
    const lastUser = messages.findLastIndex((m) => m.role === "user");
    if (lastUser < 0) return;
    void run(messages.slice(0, lastUser + 1));
  }, [busy, messages, run]);

  const stop = () => abortRef.current?.abort();

  const startOver = () => {
    abortRef.current?.abort();
    setMessages([]);
    setInput("");
    keep(userId, []);
    inputRef.current?.focus();
  };

  const rate = (id: string, rating: "up" | "down") =>
    setMessages((list) => list.map((m) => (m.id === id ? { ...m, rating: m.rating === rating ? undefined : rating } : m)));

  const copy = (message: Message) => {
    const text = message.role === "model" ? splitFollowups(message.text).body : message.text;
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(message.id);
      window.setTimeout(() => setCopied((current) => (current === message.id ? null : current)), 1600);
    });
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    ask(input);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    // On a phone the return key makes a new line; the arrow sends.
    if (window.matchMedia("(pointer: coarse)").matches) return;
    event.preventDefault();
    ask(input);
  };

  const lastModel = messages.findLastIndex((m) => m.role === "model");
  const empty = ready && messages.length === 0;

  return (
    <div className="ai-chat mx-auto flex w-full max-w-3xl flex-col">
      <div className="mb-4 flex items-center gap-3">
        <span className="ai-logo" aria-hidden>
          <Sparkles className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="text-lg font-semibold leading-tight text-ink">7AI</h1>
          <p className="truncate text-xs text-ink-muted">{t("subtitle")}</p>
        </div>
        {messages.length > 0 ? (
          <button type="button" onClick={startOver} className="ai-icon-button" aria-label={t("newChat")} title={t("newChat")}>
            <SquarePen className="size-[1.125rem]" aria-hidden />
          </button>
        ) : null}
      </div>

      {empty ? (
        <section className="ai-welcome" aria-labelledby="ai-hello">
          <span className="ai-logo ai-logo-lg" aria-hidden>
            <Sparkles className="size-7" />
          </span>
          <h2 id="ai-hello" className="mt-4 text-xl font-semibold text-ink sm:text-2xl">
            {firstName ? t("hello", { name: firstName }) : t("helloNoName")}
          </h2>
          <p className="mt-1.5 max-w-md text-sm text-ink-secondary">{t("intro")}</p>
          <div className="mt-6 grid w-full gap-2 sm:grid-cols-2">
            {suggestions.map((suggestion) => (
              <button key={suggestion} type="button" className="ai-suggestion" onClick={() => ask(suggestion)}>
                {suggestion}
              </button>
            ))}
          </div>
        </section>
      ) : null}

      <ol className="flex flex-col gap-6" aria-live="polite" aria-busy={busy}>
        {messages.map((message, index) => {
          if (message.role === "user") {
            return (
              <li key={message.id} className="group flex flex-col items-end gap-1">
                <div className="ai-user-bubble">{message.text}</div>
                <button
                  type="button"
                  onClick={() => copy(message)}
                  className="ai-icon-button ai-icon-button-sm opacity-60 transition-opacity group-hover:opacity-100"
                  aria-label={t("copy")}
                  title={t("copy")}
                >
                  {copied === message.id ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
                </button>
              </li>
            );
          }
          const { body, followups } = splitFollowups(message.text);
          const writing = busy && index === messages.length - 1;
          const isLast = index === lastModel;
          return (
            <li key={message.id} className="flex flex-col gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-ink-secondary">
                <span className="ai-logo ai-logo-sm" aria-hidden>
                  <Sparkles className="size-3" />
                </span>
                7AI
              </div>
              {body ? <MarkdownView text={body} /> : null}
              {writing && !body ? (
                <p className="ai-thinking" role="status">
                  <span className="ai-dots" aria-hidden><i /><i /><i /></span>
                  {t("thinking")}
                </p>
              ) : null}
              {message.error ? <p className="ai-error" role="alert">{t(`errors.${message.error}`)}</p> : null}
              {!writing && (body || message.error) ? (
                <div className="-ms-1.5 flex items-center gap-0.5">
                  {body ? (
                    <button type="button" onClick={() => copy(message)} className="ai-icon-button ai-icon-button-sm" aria-label={t("copy")} title={t("copy")}>
                      {copied === message.id ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />}
                    </button>
                  ) : null}
                  {body ? (
                    <>
                      <button
                        type="button"
                        onClick={() => rate(message.id, "up")}
                        className={cn("ai-icon-button ai-icon-button-sm", message.rating === "up" && "text-brand-text")}
                        aria-label={t("like")}
                        aria-pressed={message.rating === "up"}
                        title={t("like")}
                      >
                        <ThumbsUp className="size-4" fill={message.rating === "up" ? "currentColor" : "none"} aria-hidden />
                      </button>
                      <button
                        type="button"
                        onClick={() => rate(message.id, "down")}
                        className={cn("ai-icon-button ai-icon-button-sm", message.rating === "down" && "text-brand-text")}
                        aria-label={t("dislike")}
                        aria-pressed={message.rating === "down"}
                        title={t("dislike")}
                      >
                        <ThumbsDown className="size-4" fill={message.rating === "down" ? "currentColor" : "none"} aria-hidden />
                      </button>
                    </>
                  ) : null}
                  {isLast && !busy ? (
                    <button type="button" onClick={regenerate} className="ai-icon-button ai-icon-button-sm" aria-label={t("regenerate")} title={t("regenerate")}>
                      <RotateCcw className="size-4" aria-hidden />
                    </button>
                  ) : null}
                </div>
              ) : null}
              {isLast && !busy && followups.length > 0 ? (
                <div className="flex flex-col items-start gap-1.5" aria-label={t("followups")}>
                  {followups.map((followup) => (
                    <button key={followup} type="button" className="ai-followup" onClick={() => ask(followup)}>
                      <ArrowUp className="size-3.5 shrink-0 rotate-45 text-ink-muted" aria-hidden />
                      <span>{followup}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
      <div ref={endRef} className="h-4" aria-hidden />

      <div className="ai-composer-wrap">
      <form onSubmit={onSubmit} className="ai-composer">
        <label htmlFor="ai-input" className="sr-only">{t("placeholder")}</label>
        <textarea
          id="ai-input"
          ref={inputRef}
          value={input}
          onChange={(event) => setInput(event.target.value.slice(0, MAX_INPUT))}
          onKeyDown={onKeyDown}
          placeholder={t("placeholder")}
          rows={1}
          enterKeyHint="send"
          className="ai-input"
        />
        {busy ? (
          <button type="button" onClick={stop} className="ai-send" aria-label={t("stop")} title={t("stop")}>
            <Square className="size-3.5" fill="currentColor" aria-hidden />
          </button>
        ) : (
          <button type="submit" className="ai-send" disabled={!input.trim()} aria-label={t("send")} title={t("send")}>
            <ArrowUp className="size-[1.125rem]" aria-hidden />
          </button>
        )}
      </form>
      <p className="mt-1.5 text-center text-[0.6875rem] text-ink-muted">{t("disclaimer")}</p>
      </div>
    </div>
  );
}
