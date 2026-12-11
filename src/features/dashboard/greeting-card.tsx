"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState, type ReactNode } from "react";
import { dayPart, type DayPart } from "@/lib/i18n/format";

/**
 * The dashboard's first card: the date, "Рӯз ба хайр, Комрон", and the one
 * or two things this person most likely came to do. Plain type on the page's
 * own surface — no picture, no motion — as on an official site.
 *
 * The server chooses the greeting by the school's clock; a page left open
 * across six o'clock looks at the clock again every minute.
 */
export function GreetingCard({
  name,
  timeZone,
  initialPart,
  dateLine,
  actions,
}: {
  name: string;
  timeZone?: string;
  initialPart: DayPart;
  dateLine?: string;
  actions?: ReactNode;
}) {
  const t = useTranslations("portal.dashboard");
  const [part, setPart] = useState<DayPart>(initialPart);

  useEffect(() => {
    const tick = () => setPart(dayPart(timeZone));
    const first = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, 60_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [timeZone]);

  return (
    <section className="mb-6 rounded-xl border border-line bg-surface px-5 py-5 sm:px-6" aria-labelledby="greeting-title">
      {dateLine ? <p className="text-sm text-ink-muted">{dateLine}</p> : null}
      <h1 id="greeting-title" className="mt-1 text-xl font-semibold text-ink sm:text-2xl">
        {name ? `${t(`greetings.${part}`)}, ${name}` : t(`greetings.${part}`)}
      </h1>
      {actions ? <div className="mt-4 grid max-w-md grid-flow-col auto-cols-fr gap-2 *:w-full *:min-w-0 *:whitespace-normal">{actions}</div> : null}
    </section>
  );
}
