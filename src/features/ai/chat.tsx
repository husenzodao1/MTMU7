"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent, type KeyboardEvent, type TouchEvent } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import {
  ArrowUp,
  Camera,
  Check,
  ChevronLeft,
  ChevronUp,
  ChevronsRight,
  Copy,
  EllipsisVertical,
  ImageIcon,
  LoaderCircle,
  PanelLeft,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  Search,
  Square,
  SquarePen,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  X,
} from "lucide-react";
import { SevenAiMark } from "@/components/brand/seven-ai-mark";
import { splitFollowups } from "@/lib/ai/stream";
import { cn } from "@/lib/utils/cn";
import { MarkdownView } from "./markdown-view";

/*
 * 7AI, on the whole screen. The chats are kept on this device only
 * (localStorage, one key per person, emptied on sign-out by lib/kept-pages);
 * every question goes to /api/ai/chat, which answers in lines of JSON as the
 * reply is written. A swipe to the right (or the button at the top) opens
 * the list of chats.
 */

type Role = "user" | "model";
type ErrorCode = "not_configured" | "limit" | "unavailable" | "blocked" | "interrupted" | "network" | "signin" | "generic";

interface Photo {
  mimeType: "image/jpeg";
  /** Base64 of the photo as sent; only while the question is on its way, never kept. */
  data: string;
  /** A small copy to show in the chat, kept with it. */
  thumb: string;
}

interface Message {
  id: string;
  role: Role;
  /** What was written: the question, or the answer as it came, follow-ups and all. */
  text: string;
  /** The small copy of a photo sent with a question. */
  thumb?: string;
  rating?: "up" | "down";
  error?: ErrorCode;
}

interface Chat {
  id: string;
  title: string;
  updated: number;
  /** Kept at the top of the list. */
  pinned?: boolean;
  messages: Message[];
}

interface Store {
  current: string | null;
  chats: Chat[];
}

type Turn = { role: Role; text: string; images?: Array<{ mimeType: string; data: string }> };

const KEEP_MESSAGES = 40;
const KEEP_CHATS = 30;
const MAX_INPUT = 12000;
/** No word from the server for this long: the answer is given up on. */
const SILENCE_MS = 90_000;
const PHOTO_EDGE = 1600;
const THUMB_EDGE = 480;

function newId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }
}

const storageKey = (userId: string) => `7ai:v2:${userId}`;
const oldKey = (userId: string) => `7ai:v1:${userId}`;

function cleanMessages(list: unknown): Message[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter(
      (m): m is Message =>
        typeof m === "object" &&
        m !== null &&
        typeof (m as Message).id === "string" &&
        ((m as Message).role === "user" || (m as Message).role === "model") &&
        typeof (m as Message).text === "string",
    )
    .map((m) => ({ ...m, thumb: typeof m.thumb === "string" && m.thumb.startsWith("data:image/") ? m.thumb : undefined }))
    .slice(-KEEP_MESSAGES);
}

function titleOf(messages: Message[], photoTitle: string): string {
  const first = messages.find((m) => m.role === "user");
  if (!first) return "";
  const text = first.text.replace(/\s+/g, " ").trim();
  if (!text) return photoTitle;
  return text.length > 60 ? `${text.slice(0, 57)}…` : text;
}

function readStore(userId: string, photoTitle: string): Store {
  try {
    const raw = window.localStorage.getItem(storageKey(userId));
    if (raw) {
      const parsed = JSON.parse(raw) as { current?: unknown; chats?: unknown };
      const chats = (Array.isArray(parsed.chats) ? (parsed.chats as unknown[]) : [])
        .filter((c): c is Chat => typeof c === "object" && c !== null && typeof (c as Chat).id === "string")
        .map((c) => ({
          id: c.id,
          title: typeof c.title === "string" ? c.title : "",
          updated: Number(c.updated) || 0,
          pinned: c.pinned === true || undefined,
          messages: cleanMessages(c.messages),
        }))
        .filter((c) => c.messages.length > 0)
        .slice(0, KEEP_CHATS);
      const current = typeof parsed.current === "string" && chats.some((c) => c.id === parsed.current) ? parsed.current : null;
      return { current, chats };
    }
    // The single chat kept before there were several becomes the first of them.
    const old = window.localStorage.getItem(oldKey(userId));
    if (old) {
      window.localStorage.removeItem(oldKey(userId));
      const messages = cleanMessages(JSON.parse(old));
      if (messages.length > 0) {
        const chat = { id: newId(), title: titleOf(messages, photoTitle), updated: Date.now(), messages };
        return { current: chat.id, chats: [chat] };
      }
    }
  } catch {
    // Unreadable: start afresh.
  }
  return { current: null, chats: [] };
}

function writeStore(userId: string, store: Store): void {
  const kept: Store = {
    current: store.current,
    chats: store.chats
      .map((c) => ({ ...c, messages: c.messages.filter((m) => m.text.trim().length > 0 || m.error || m.thumb).slice(-KEEP_MESSAGES) }))
      .filter((c) => c.messages.length > 0)
      .slice(0, KEEP_CHATS),
  };
  try {
    if (kept.chats.length === 0) window.localStorage.removeItem(storageKey(userId));
    else window.localStorage.setItem(storageKey(userId), JSON.stringify(kept));
  } catch {
    // Full: the photos' small copies go first.
    try {
      const lighter: Store = {
        ...kept,
        chats: kept.chats.map((c) => ({ ...c, messages: c.messages.map((m) => ({ ...m, thumb: undefined })) })),
      };
      window.localStorage.setItem(storageKey(userId), JSON.stringify(lighter));
    } catch {
      // The talk lasts as long as the page.
    }
  }
}

/** The talk as the server takes it: questions and answers in turn, nothing that failed. */
function historyOf(messages: Message[], photo: Photo | null): Turn[] {
  const turns: Turn[] = [];
  for (const message of messages) {
    let text = message.role === "model" ? splitFollowups(message.text).body : message.text.trim();
    if (!text && message.role === "user" && message.thumb) text = "(photo)";
    if (!text) continue;
    const last = turns.at(-1);
    if (last && last.role === message.role) last.text = `${last.text}\n\n${text}`.slice(0, MAX_INPUT);
    else turns.push({ role: message.role, text: text.slice(0, MAX_INPUT) });
  }
  while (turns.length > 0 && turns[0]?.role !== "user") turns.shift();
  const last = turns.at(-1);
  if (photo && last?.role === "user") {
    last.images = [{ mimeType: photo.mimeType, data: photo.data }];
    if (last.text === "(photo)") last.text = "";
  }
  return turns;
}

function errorFromStatus(status: number, code: unknown): ErrorCode {
  if (code === "not_configured") return "not_configured";
  if (code === "limit" || status === 429) return "limit";
  if (status === 401) return "signin";
  if (code === "unavailable" || status >= 500) return "unavailable";
  return "generic";
}

interface Picture {
  source: CanvasImageSource;
  width: number;
  height: number;
  close: () => void;
}

/**
 * The photo read once, as small as the decoder allows: a phone's camera makes
 * pictures of 50 megapixels and more, and two full copies of one in memory at
 * once are more than many phones give a page.
 */
async function readPicture(file: Blob): Promise<Picture> {
  if (typeof createImageBitmap === "function") {
    const tries: ImageBitmapOptions[] = [
      { imageOrientation: "from-image", resizeWidth: PHOTO_EDGE, resizeQuality: "high" },
      { imageOrientation: "from-image" },
    ];
    for (const options of tries) {
      try {
        const bitmap = await createImageBitmap(file, options);
        if (bitmap.width > 0 && bitmap.height > 0) return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
        bitmap.close();
      } catch {
        // The next way.
      }
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error("unreadable"));
      element.src = url;
    });
    if (!image.naturalWidth || !image.naturalHeight) throw new Error("empty");
    return { source: image, width: image.naturalWidth, height: image.naturalHeight, close: () => URL.revokeObjectURL(url) };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

/** The picture as JPEG, its longest side at most `edge`. */
function jpegOf(picture: Picture, edge: number, quality: number): string {
  const scale = Math.min(1, edge / Math.max(picture.width, picture.height));
  const width = Math.max(1, Math.round(picture.width * scale));
  const height = Math.max(1, Math.round(picture.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no canvas");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  context.imageSmoothingQuality = "high";
  context.drawImage(picture.source, 0, 0, width, height);
  const url = canvas.toDataURL("image/jpeg", quality);
  canvas.width = 0;
  canvas.height = 0;
  if (!url.startsWith("data:image/jpeg")) throw new Error("no jpeg");
  return url;
}

/** When a chat was last written in, the way the list shows it. */
function whenLabel(updated: number, dayStart: number, yesterday: string, months: string[]): string {
  const date = new Date(updated);
  if (updated >= dayStart) return `${date.getHours()}:${String(date.getMinutes()).padStart(2, "0")}`;
  if (updated >= dayStart - 86_400_000) return yesterday;
  const month = months[date.getMonth()] ?? String(date.getMonth() + 1);
  const sameYear = date.getFullYear() === new Date(dayStart).getFullYear();
  return sameYear ? `${date.getDate()} ${month}` : `${date.getDate()} ${month} ${date.getFullYear()}`;
}

type DayPart = "morning" | "day" | "evening" | "night";
function dayPart(hour: number): DayPart {
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 17) return "day";
  if (hour >= 17 && hour < 23) return "evening";
  return "night";
}

/** Where a touch may not start a swipe: things that move sideways themselves. */
function ownsSideways(target: EventTarget | null): boolean {
  for (let el = target instanceof Element ? target : null; el; el = el.parentElement) {
    if (el.matches("input, textarea, pre, table, [data-swipe='own']")) return true;
    if (el.classList.contains("ai-screen")) break;
    if (el.scrollWidth > el.clientWidth + 1) {
      const overflow = getComputedStyle(el).overflowX;
      if (overflow === "auto" || overflow === "scroll") return true;
    }
  }
  return false;
}

export function AiChat({
  userId,
  firstName,
  fullName,
  suggestions,
}: {
  userId: string;
  firstName: string;
  fullName: string;
  suggestions: string[];
}) {
  const t = useTranslations("portal.ai");
  const locale = useLocale();
  const [store, setStore] = useState<Store>({ current: null, chats: [] });
  const [ready, setReady] = useState(false);
  const [part, setPart] = useState<DayPart | null>(null);
  const [dayStart, setDayStart] = useState(0);
  const [input, setInput] = useState("");
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [photoError, setPhotoError] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  /** Answers written while the page is open: their words fade in as they come. */
  const [liveIds, setLiveIds] = useState<string[]>([]);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameText, setRenameText] = useState("");
  const [query, setQuery] = useState("");
  const [listOpen, setListOpen] = useState(true);
  const [attachOpen, setAttachOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const cameraRef = useRef<HTMLInputElement | null>(null);
  const galleryRef = useRef<HTMLInputElement | null>(null);
  const followRef = useRef(true);
  const swipeRef = useRef<{ x: number; y: number; open: boolean } | null>(null);
  const menuRef = useRef<string | null>(null);
  const photoTurnRef = useRef(0);

  useEffect(() => {
    menuRef.current = menuFor;
  }, [menuFor]);

  const currentId = store.current;
  const chat = store.chats.find((c) => c.id === currentId) ?? null;
  const messages = useMemo(() => chat?.messages ?? [], [chat]);

  // What is kept on this device, read once the page is in place (the server has none of it).
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      setStore(readStore(userId, t("photoChat")));
      const now = new Date();
      setPart(dayPart(now.getHours()));
      setDayStart(new Date(now).setHours(0, 0, 0, 0));
      setReady(true);
    });
    return () => cancelAnimationFrame(frame);
  }, [userId, t]);

  useEffect(() => {
    if (ready && !busy) writeStore(userId, store);
  }, [ready, busy, store, userId]);

  useEffect(() => () => abortRef.current?.abort(), []);

  // The page behind neither scrolls nor refreshes under the chat.
  useEffect(() => {
    const root = document.documentElement;
    const before = root.style.overflow;
    root.style.overflow = "hidden";
    root.dataset.aiOpen = "";
    return () => {
      root.style.overflow = before;
      delete root.dataset.aiOpen;
    };
  }, []);

  // Follows the answer down as it is written, unless the reader has scrolled up to read.
  const onScroll = () => {
    const el = scrollerRef.current;
    if (!el) return;
    followRef.current = el.scrollHeight - el.clientHeight - el.scrollTop < 160;
  };
  useEffect(() => {
    if (busy && followRef.current) endRef.current?.scrollIntoView({ block: "end" });
  }, [messages, busy]);

  // Escape closes what is open over the chat.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (menuRef.current) {
        setMenuFor(null);
        return;
      }
      setHistoryOpen(false);
      setAttachOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const resize = useCallback(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 176)}px`;
  }, []);
  useEffect(resize, [input, resize]);

  /** Changes one chat; a chat is made by its first question. */
  const patchChat = useCallback(
    (chatId: string, change: (messages: Message[]) => Message[]) => {
      setStore((was) => {
        const existing = was.chats.find((c) => c.id === chatId);
        const next = change(existing?.messages ?? []);
        const updated: Chat = { id: chatId, title: existing?.title || titleOf(next, t("photoChat")), updated: Date.now(), messages: next };
        return { current: was.current, chats: [updated, ...was.chats.filter((c) => c.id !== chatId)] };
      });
    },
    [t],
  );

  const run = useCallback(
    async (chatId: string, thread: Message[], sentPhoto: Photo | null) => {
      const answer: Message = { id: newId(), role: "model", text: "" };
      patchChat(chatId, () => [...thread, answer]);
      setBusy(true);
      followRef.current = true;
      requestAnimationFrame(() => endRef.current?.scrollIntoView({ block: "end", behavior: "smooth" }));

      const controller = new AbortController();
      abortRef.current = controller;
      let silence = window.setTimeout(() => controller.abort("silence"), SILENCE_MS);
      const heard = () => {
        window.clearTimeout(silence);
        silence = window.setTimeout(() => controller.abort("silence"), SILENCE_MS);
      };
      let raw = "";
      const update = (patch: Partial<Message>) =>
        patchChat(chatId, (list) => list.map((m) => (m.id === answer.id ? { ...m, ...patch } : m)));

      // The answer is shown a few words at a time, at an even pace that keeps
      // up with what has come: never a whole block at once.
      const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      let shown = 0;
      let cursor = 0;
      let ended = false;
      let frame = 0;
      let lastTick = 0;
      let drained: (() => void) | null = null;
      const tick = (now: number) => {
        frame = 0;
        const dt = lastTick ? Math.min(64, now - lastTick) : 16;
        lastTick = now;
        const backlog = raw.length - cursor;
        let moved = false;
        if (raw.length > shown) {
          // Letters a second: steady when little waits, faster when much does.
          const rate = calm || document.hidden ? Infinity : Math.max(ended ? 260 : 55, backlog * (ended ? 5 : 2.2));
          cursor = Math.min(raw.length, cursor + (rate * dt) / 1000);
          let cut = Math.ceil(cursor);
          if (cut < raw.length) {
            // Whole words only; a word still being written waits for its end.
            const space = raw.slice(cut).search(/\s/);
            cut = space >= 0 ? cut + space : ended ? raw.length : shown;
          }
          if (cut > shown) {
            shown = cut;
            moved = true;
            update({ text: raw.slice(0, shown) });
          }
        }
        // Nothing more can be shown until the word being written ends: wait for it.
        if (shown < raw.length && (moved || cursor < raw.length || ended)) frame = requestAnimationFrame(tick);
        else {
          lastTick = 0;
          if (ended) drained?.();
        }
      };
      const wake = () => {
        if (!frame) frame = requestAnimationFrame(tick);
      };
      /** Waits until what has come is on the screen (not long, in any case). */
      const drain = () =>
        new Promise<void>((resolve) => {
          ended = true;
          if (shown >= raw.length) return resolve();
          drained = resolve;
          window.setTimeout(resolve, 6000);
          wake();
        });
      const settle = () => {
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        ended = true;
        shown = raw.length;
      };
      const flush = wake;
      setLiveIds((was) => [...was.slice(-20), answer.id]);

      try {
        const response = await fetch("/api/ai/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ locale, messages: historyOf(thread, sentPhoto) }),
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
          heard();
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
              flush();
            } else if (event.t === "done") {
              finished = true;
            } else if (event.t === "error") {
              finished = true;
              settle();
              const code: ErrorCode = event.code === "blocked" ? "blocked" : event.code === "interrupted" ? "interrupted" : "unavailable";
              update({ text: raw, error: raw ? "interrupted" : code });
            }
          }
        }
        if (finished) await drain();
        settle();
        if (!finished) update({ text: raw, error: raw ? "interrupted" : "unavailable" });
        else update({ text: raw });
      } catch {
        settle();
        const reason: unknown = controller.signal.reason;
        const stopped = controller.signal.aborted && reason !== "silence";
        if (stopped) update({ text: raw });
        else update({ text: raw, error: raw ? "interrupted" : reason === "silence" ? "unavailable" : "network" });
      } finally {
        window.clearTimeout(silence);
        if (abortRef.current === controller) abortRef.current = null;
        setBusy(false);
      }
    },
    [locale, patchChat],
  );

  const ask = useCallback(
    (question: string) => {
      const text = question.trim().slice(0, MAX_INPUT);
      const sending = photo;
      if ((!text && !sending) || busy || photoBusy) return;
      const chatId = currentId ?? newId();
      if (!currentId) setStore((was) => ({ ...was, current: chatId }));
      const thread: Message[] = [...messages, { id: newId(), role: "user", text: text || t("photoQuestion"), thumb: sending?.thumb }];
      setInput("");
      setPhoto(null);
      setPhotoError(false);
      setAttachOpen(false);
      void run(chatId, thread, sending);
    },
    [busy, currentId, messages, photo, photoBusy, run, t],
  );

  const regenerate = useCallback(() => {
    if (busy || !currentId) return;
    const lastUser = messages.findLastIndex((m) => m.role === "user");
    if (lastUser < 0) return;
    void run(currentId, messages.slice(0, lastUser + 1), null);
  }, [busy, currentId, messages, run]);

  const stop = () => abortRef.current?.abort();

  const openChat = (id: string | null) => {
    abortRef.current?.abort();
    setStore((was) => ({ ...was, current: id }));
    setHistoryOpen(false);
    setMenuFor(null);
    setRenaming(null);
    setInput("");
    setPhoto(null);
    setPhotoBusy(false);
    photoTurnRef.current += 1;
    followRef.current = true;
    requestAnimationFrame(() => endRef.current?.scrollIntoView({ block: "end" }));
  };

  const deleteChat = (id: string) => {
    if (id === store.current) abortRef.current?.abort();
    setMenuFor(null);
    setStore((was) => ({ current: was.current === id ? null : was.current, chats: was.chats.filter((c) => c.id !== id) }));
  };

  const togglePin = (id: string) => {
    setMenuFor(null);
    setStore((was) => ({ ...was, chats: was.chats.map((c) => (c.id === id ? { ...c, pinned: c.pinned ? undefined : true } : c)) }));
  };

  const startRename = (id: string) => {
    const item = store.chats.find((c) => c.id === id);
    setMenuFor(null);
    setRenaming(id);
    setRenameText(item?.title || "");
  };

  const finishRename = () => {
    const id = renaming;
    const title = renameText.replace(/\s+/g, " ").trim().slice(0, 80);
    setRenaming(null);
    if (!id || !title) return;
    setStore((was) => ({ ...was, chats: was.chats.map((c) => (c.id === id ? { ...c, title } : c)) }));
  };

  const rate = (id: string, rating: "up" | "down") => {
    if (!store.current) return;
    patchChat(store.current, (list) => list.map((m) => (m.id === id ? { ...m, rating: m.rating === rating ? undefined : rating } : m)));
  };

  const copy = (message: Message) => {
    const text = message.role === "model" ? splitFollowups(message.text).body : message.text;
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(message.id);
      window.setTimeout(() => setCopied((current) => (current === message.id ? null : current)), 1600);
    });
  };

  const onPhoto = async (event: ChangeEvent<HTMLInputElement>) => {
    const field = event.currentTarget;
    const file = field.files?.[0] ?? null;
    setAttachOpen(false);
    if (!file) {
      field.value = "";
      return;
    }
    const turn = ++photoTurnRef.current;
    setPhotoError(false);
    setPhoto(null);
    setPhotoBusy(true);
    try {
      const picture = await readPicture(file);
      let full: string;
      let thumb: string;
      try {
        full = jpegOf(picture, PHOTO_EDGE, 0.85);
        thumb = jpegOf(picture, THUMB_EDGE, 0.75);
      } finally {
        picture.close();
      }
      if (turn !== photoTurnRef.current) return;
      setPhoto({ mimeType: "image/jpeg", data: full.slice(full.indexOf(",") + 1), thumb });
      inputRef.current?.focus({ preventScroll: true });
    } catch {
      if (turn === photoTurnRef.current) setPhotoError(true);
    } finally {
      // Emptied only now, so the same photo can be picked again.
      field.value = "";
      if (turn === photoTurnRef.current) setPhotoBusy(false);
    }
  };

  const removePhoto = () => {
    photoTurnRef.current += 1;
    setPhoto(null);
    setPhotoBusy(false);
    setPhotoError(false);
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

  // A swipe to the right opens the chats; to the left, closes them.
  const onTouchStart = (event: TouchEvent) => {
    const touch = event.touches[0];
    if (event.touches.length !== 1 || !touch || (!historyOpen && ownsSideways(event.target))) {
      swipeRef.current = null;
      return;
    }
    swipeRef.current = { x: touch.clientX, y: touch.clientY, open: historyOpen };
  };
  const onTouchEnd = (event: TouchEvent) => {
    const start = swipeRef.current;
    swipeRef.current = null;
    const touch = event.changedTouches[0];
    if (!start || !touch) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dx) < 64 || Math.abs(dy) > Math.abs(dx) * 0.6) return;
    if (dx > 0 && !start.open) {
      setAttachOpen(false);
      inputRef.current?.blur();
      setHistoryOpen(true);
    } else if (dx < 0 && start.open) {
      setHistoryOpen(false);
    }
  };

  const lastModel = messages.findLastIndex((m) => m.role === "model");
  const empty = ready && messages.length === 0;
  const greeting = part ? t(`greeting.${part}`) : "";
  const monthNames = t("months").split(" ");
  const needle = query.trim().toLocaleLowerCase();
  const listed = [...store.chats]
    .filter(
      (c) =>
        !needle ||
        (c.title || "").toLocaleLowerCase().includes(needle) ||
        c.messages.some((m) => m.text.toLocaleLowerCase().includes(needle)),
    )
    .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updated - a.updated);
  const menuChat = store.chats.find((c) => c.id === menuFor) ?? null;
  const initial = (fullName || firstName || "7").trim().charAt(0).toLocaleUpperCase();
  const rows = [suggestions.filter((_, i) => i % 2 === 0), suggestions.filter((_, i) => i % 2 === 1)].filter((row) => row.length > 0);

  return (
    <div className="ai-screen" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
      <header className="ai-top">
        <Link href="/dashboard" className="ai-icon-button" aria-label={t("back")} title={t("back")}>
          <ChevronLeft className="size-5" aria-hidden />
        </Link>
        <button
          type="button"
          className="ai-icon-button"
          onClick={() => setHistoryOpen(true)}
          aria-label={t("history")}
          title={t("history")}
          aria-expanded={historyOpen}
          aria-controls="ai-history"
        >
          <PanelLeft className="size-[1.125rem]" aria-hidden />
        </button>
        <h1 className="ai-top-title">
          <SevenAiMark className="h-[1.375rem]" title="7AI" />
        </h1>
        <span className="ai-top-spacer" aria-hidden />
        <button
          type="button"
          onClick={() => openChat(null)}
          className="ai-icon-button"
          aria-label={t("newChat")}
          title={t("newChat")}
          disabled={!store.current}
        >
          <SquarePen className="size-[1.125rem]" aria-hidden />
        </button>
      </header>

      <div ref={scrollerRef} onScroll={onScroll} className="ai-scroll">
        {empty ? (
          <section className="ai-welcome" aria-labelledby="ai-hello">
            <SevenAiMark className="ai-welcome-mark" strokeWidth={1.8} />
            <h2 id="ai-hello" className="ai-hello">
              {greeting ? (firstName ? t("greetingName", { greeting, name: firstName }) : greeting) : " "}
            </h2>
            <p className="ai-nudge">{part ? t(`nudge.${part}`) : " "}</p>
          </section>
        ) : null}

        {ready && !empty ? (
          <ol className="ai-thread" aria-live="polite" aria-busy={busy}>
            {messages.map((message, index) => {
              if (message.role === "user") {
                return (
                  <li key={message.id} className="ai-turn-user group">
                    {message.thumb ? (
                      // eslint-disable-next-line @next/next/no-img-element -- a photo kept on this device, not a page asset
                      <img src={message.thumb} alt={t("photo")} className="ai-user-photo" />
                    ) : null}
                    {message.text ? <div className="ai-user-bubble">{message.text}</div> : null}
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
                <li key={message.id} className="ai-turn-model">
                  {body ? <MarkdownView text={body} live={liveIds.includes(message.id)} /> : null}
                  {writing && !body ? (
                    <span className="ai-dots" role="status">
                      <i aria-hidden />
                      <i aria-hidden />
                      <i aria-hidden />
                      <span className="sr-only">{t("thinking")}</span>
                    </span>
                  ) : null}
                  {message.error ? (
                    <p className="ai-error" role="alert">
                      {t(`errors.${message.error}`)}
                    </p>
                  ) : null}
                  {!writing && (body || message.error) ? (
                    <div className="-ms-1.5 flex items-center gap-0.5">
                      {body ? (
                        <>
                          <button type="button" onClick={() => copy(message)} className="ai-icon-button ai-icon-button-sm" aria-label={t("copy")} title={t("copy")}>
                            {copied === message.id ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />}
                          </button>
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
        ) : null}
        <div ref={endRef} className="h-2" aria-hidden />
      </div>

      <div className="ai-bottom">
        {empty && rows.length > 0 ? (
          <div className="ai-marquee" role="group" aria-label={t("followups")} data-swipe="own">
            {rows.map((row, r) => (
              <div key={r} className="ai-marquee-row" data-row={r}>
                <div className="ai-marquee-track">
                  {[...row, ...row].map((suggestion, i) => (
                    <button
                      key={`${suggestion}-${i}`}
                      type="button"
                      className="ai-chip"
                      onClick={() => ask(suggestion)}
                      tabIndex={i >= row.length ? -1 : undefined}
                      aria-hidden={i >= row.length || undefined}
                    >
                      {suggestion}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : null}

        {photoError ? (
          <p className="ai-error mx-1 mb-2" role="alert">
            {t("photoFailed")}
          </p>
        ) : null}

        <form onSubmit={onSubmit} className="ai-composer" data-photo={photo || photoBusy ? "" : undefined}>
          {photo || photoBusy ? (
            <div className="ai-photo-preview" data-busy={photoBusy || undefined}>
              {photo ? (
                // eslint-disable-next-line @next/next/no-img-element -- a photo on this device, not a page asset
                <img src={photo.thumb} alt={t("photo")} />
              ) : (
                <span className="ai-photo-wait" role="status">
                  <LoaderCircle className="size-5 animate-spin" aria-hidden />
                  <span className="sr-only">{t("photoLoading")}</span>
                </span>
              )}
              <button type="button" onClick={removePhoto} className="ai-photo-remove" aria-label={t("removePhoto")} title={t("removePhoto")}>
                <X className="size-4" strokeWidth={2.5} aria-hidden />
              </button>
            </div>
          ) : null}
          <div className="ai-composer-row">
            <div className="relative shrink-0">
              <button
                type="button"
                className="ai-attach"
                onClick={() => setAttachOpen((was) => !was)}
                aria-label={t("attach")}
                title={t("attach")}
                aria-expanded={attachOpen}
                aria-haspopup="menu"
                disabled={busy}
              >
                <Plus className={cn("size-5 transition-transform duration-200", attachOpen && "rotate-45")} aria-hidden />
              </button>
              {attachOpen ? (
                <div className="ai-attach-menu" role="menu">
                  <button type="button" role="menuitem" onClick={() => cameraRef.current?.click()}>
                    <Camera className="size-[1.125rem]" aria-hidden />
                    {t("camera")}
                  </button>
                  <button type="button" role="menuitem" onClick={() => galleryRef.current?.click()}>
                    <ImageIcon className="size-[1.125rem]" aria-hidden />
                    {t("gallery")}
                  </button>
                </div>
              ) : null}
              <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={onPhoto} tabIndex={-1} />
              <input ref={galleryRef} type="file" accept="image/*" className="hidden" onChange={onPhoto} tabIndex={-1} />
            </div>
            <label htmlFor="ai-input" className="sr-only">
              {t("placeholder")}
            </label>
            <textarea
              id="ai-input"
              ref={inputRef}
              value={input}
              onChange={(event) => setInput(event.target.value.slice(0, MAX_INPUT))}
              onKeyDown={onKeyDown}
              onFocus={() => setAttachOpen(false)}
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
              <button type="submit" className="ai-send" disabled={photoBusy || (!input.trim() && !photo)} aria-label={t("send")} title={t("send")}>
                <ArrowUp className="size-[1.125rem]" aria-hidden />
              </button>
            )}
          </div>
        </form>
        <p className="ai-disclaimer">{t("disclaimer")}</p>
      </div>

      {/* The chats, over the whole screen, from the left. */}
      <div className="ai-history-scrim" data-open={historyOpen || undefined} onClick={() => setHistoryOpen(false)} aria-hidden />
      <aside id="ai-history" className="ai-history" data-open={historyOpen || undefined} aria-label={t("history")} inert={!historyOpen}>
        <div className="ai-history-head">
          <span className="ai-history-avatar" aria-hidden>
            {initial}
          </span>
          <p className="ai-history-name">{fullName || firstName}</p>
          <button type="button" className="ai-history-round" onClick={() => setHistoryOpen(false)} aria-label={t("close")} title={t("close")}>
            <ChevronsRight className="size-5" aria-hidden />
          </button>
        </div>

        <div className="ai-history-list">
          <button type="button" className="ai-history-section" onClick={() => setListOpen((was) => !was)} aria-expanded={listOpen}>
            <span>{t("history")}</span>
            <ChevronUp className={cn("size-[1.125rem] transition-transform duration-200", !listOpen && "rotate-180")} aria-hidden />
          </button>
          {listOpen ? (
            <>
              {store.chats.length === 0 ? <p className="ai-history-empty">{t("historyEmpty")}</p> : null}
              {store.chats.length > 0 && listed.length === 0 ? <p className="ai-history-empty">{t("noResults")}</p> : null}
              <ul>
                {listed.map((item) => (
                  <li key={item.id} className="ai-history-item" data-current={item.id === store.current || undefined}>
                    {renaming === item.id ? (
                      <form
                        className="ai-history-rename"
                        onSubmit={(event) => {
                          event.preventDefault();
                          finishRename();
                        }}
                      >
                        <input
                          value={renameText}
                          onChange={(event) => setRenameText(event.target.value.slice(0, 80))}
                          onBlur={finishRename}
                          onKeyDown={(event) => {
                            if (event.key === "Escape") {
                              event.stopPropagation();
                              setRenaming(null);
                            }
                          }}
                          aria-label={t("rename")}
                          enterKeyHint="done"
                          autoFocus
                        />
                      </form>
                    ) : (
                      <button type="button" className="ai-history-open" onClick={() => openChat(item.id)}>
                        <span className="ai-history-title">{item.title || t("newChat")}</span>
                        <span className="ai-history-when">
                          {item.pinned ? <Pin className="size-3.5" aria-label={t("pinned")} /> : null}
                          {item.messages.some((m) => m.thumb) ? <ImageIcon className="size-3.5" aria-hidden /> : null}
                          {dayStart ? whenLabel(item.updated, dayStart, t("yesterday"), monthNames) : null}
                        </span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="ai-history-more"
                      onClick={() => setMenuFor(item.id)}
                      aria-label={t("chatMenu")}
                      title={t("chatMenu")}
                      aria-haspopup="dialog"
                    >
                      <EllipsisVertical className="size-5" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </div>

        <div className="ai-history-foot">
          <label className="ai-history-search">
            <Search className="size-5 shrink-0" aria-hidden />
            <span className="sr-only">{t("search")}</span>
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value.slice(0, 100))}
              placeholder={t("search")}
              enterKeyHint="search"
            />
          </label>
          <button type="button" className="ai-history-round" onClick={() => openChat(null)} aria-label={t("newChat")} title={t("newChat")}>
            <SquarePen className="size-5" aria-hidden />
          </button>
        </div>

        {/* What can be done with one chat, as a sheet from below. */}
        <div className="ai-sheet-scrim" data-open={menuChat ? "" : undefined} onClick={() => setMenuFor(null)} aria-hidden />
        <div className="ai-sheet" data-open={menuChat ? "" : undefined} role="dialog" aria-modal="true" aria-label={menuChat?.title || t("chatMenu")} inert={!menuChat}>
          <span className="ai-sheet-handle" aria-hidden />
          <button type="button" className="ai-sheet-action" data-danger="" onClick={() => menuChat && deleteChat(menuChat.id)}>
            <Trash2 className="size-6" aria-hidden />
            {t("delete")}
          </button>
          <button type="button" className="ai-sheet-action" onClick={() => menuChat && startRename(menuChat.id)}>
            <Pencil className="size-6" aria-hidden />
            {t("rename")}
          </button>
          <button type="button" className="ai-sheet-action" onClick={() => menuChat && togglePin(menuChat.id)}>
            {menuChat?.pinned ? <PinOff className="size-6" aria-hidden /> : <Pin className="size-6" aria-hidden />}
            {menuChat?.pinned ? t("unpin") : t("pin")}
          </button>
        </div>
      </aside>
    </div>
  );
}
