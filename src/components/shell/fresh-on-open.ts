"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { askFresh } from "@/components/shell/fresh";

/** How soon after a page opens its fresh data is asked for, so the tap itself is never slowed. */
const AFTER_OPEN_MS = 700;
/** Coming back to the app after this long asks again. */
const AWAY_MS = 60_000;

/**
 * In the phone app a page opens at once from what the device holds
 * (public/sw.js); a moment later its fresh data is asked for behind the
 * screen and what changed appears in place — a mark or an absence set since
 * the copy was kept is never left out of date until somebody pulls the page
 * down. The website asks the network for every page already.
 */
export function useFreshOnOpen(pathname: string) {
  const router = useRouter();
  const hiddenAt = useRef(0);

  useEffect(() => {
    if (!document.documentElement.hasAttribute("data-app")) return;
    let stopped = false;
    const timer = window.setTimeout(() => {
      void askFresh().then((go) => {
        if (go && !stopped) router.refresh();
      });
    }, AFTER_OPEN_MS);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [pathname, router]);

  useEffect(() => {
    if (!document.documentElement.hasAttribute("data-app")) return;
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        hiddenAt.current = Date.now();
        return;
      }
      if (hiddenAt.current && Date.now() - hiddenAt.current > AWAY_MS) {
        void askFresh().then((go) => {
          if (go) router.refresh();
        });
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [router]);
}
