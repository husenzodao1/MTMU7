"use client";

import { Search } from "lucide-react";
import { useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useState, type ReactNode } from "react";
import { Spinner } from "@/components/ui/button";

/**
 * What a search shows: a small spinner and "Ҷустуҷӯ…" for exactly as long as
 * the answer takes — never longer, so a quick answer is simply there — and a
 * plain "nothing found" when there is nothing.
 */

/** `start` when a search is sent; `searching` is true while its transition (`pending`) is. */
export function useSearchSweep(pending: boolean) {
  const [round, setRound] = useState(0);
  const start = useCallback(() => setRound((n) => n + 1), []);
  return { searching: round > 0 && pending, start, round };
}

/** While a search is on its way. */
export function SearchingPanel({ label }: { label: string }) {
  return (
    <div className="searching" role="status" aria-live="polite">
      <Spinner className="size-4" />
      <span>{label}</span>
    </div>
  );
}

/** "Nothing found". */
export function NotFoundNote({ label }: { label?: ReactNode }) {
  const text = useTranslations("common")("notFoundNote");
  return (
    <div className="lens-empty" role="status">
      <Search className="size-4" aria-hidden />
      <span>{label ?? text}</span>
    </div>
  );
}

/**
 * An empty list's message — unless the list is empty because a search (?q=)
 * found nothing in it: then `nothing` (surface.tsx's EmptyState). `plain` is
 * the message as it would be.
 */
export function EmptyOrNotFound({ plain, nothing }: { plain: ReactNode; nothing: ReactNode }) {
  return (
    <Suspense fallback={plain}>
      <SearchedNothing plain={plain} nothing={nothing} />
    </Suspense>
  );
}

function SearchedNothing({ plain, nothing }: { plain: ReactNode; nothing: ReactNode }) {
  return useSearchParams().get("q")?.trim() ? nothing : plain;
}
