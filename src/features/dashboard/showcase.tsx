import Link from "next/link";
import { getTranslations } from "next-intl/server";

export type ShowcaseKind = "announcement" | "news" | "event";

export interface ShowcaseCard {
  id: string;
  title: string;
  excerpt: string;
  image: string | null;
  href: string;
  /** Already formatted for the reader. */
  date: string;
  /** An urgent or important announcement is marked. */
  tone: "critical" | "important" | null;
}

/** As many as are read at one look; the rest are on the page "All". */
const LIMIT = 6;

/**
 * The dashboard's notices, as a plain list that stands still: what the
 * school needs read first — urgent, then important announcements — then
 * what is coming up, then the news. Each line is its title, what kind it is
 * and its date, in columns rather than strung together with dots.
 */
export async function Showcase({ announcements, news, events }: { announcements: ShowcaseCard[]; news: ShowcaseCard[]; events: ShowcaseCard[] }) {
  const t = await getTranslations("portal.dashboard.showcase");
  const rank = (card: ShowcaseCard) => (card.tone === "critical" ? 0 : card.tone === "important" ? 1 : 2);
  const rows = [
    ...[...announcements].sort((a, b) => rank(a) - rank(b)).map((card) => ({ card, kind: "announcement" as const })),
    ...events.map((card) => ({ card, kind: "event" as const })),
    ...news.map((card) => ({ card, kind: "news" as const })),
  ].slice(0, LIMIT);

  return (
    <section className="mb-6 rounded-xl border border-line bg-surface" aria-labelledby="showcase-title">
      <div className="flex items-center justify-between gap-4 border-b border-line px-5 py-3">
        <h2 id="showcase-title" className="text-base font-semibold text-ink">
          {t("title")}
        </h2>
        <Link href="/updates" className="text-sm font-medium text-brand-text hover:underline">
          {t("all")}
        </Link>
      </div>
      <ul className="divide-y divide-line">
        {rows.map(({ card, kind }) => (
          <li key={`${kind}-${card.id}`}>
            <Link href={card.href} className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5 px-5 py-3 hover:bg-surface-muted">
              <span className="min-w-0 truncate font-medium text-ink">{card.title}</span>
              <span className="text-sm tabular text-ink-muted">{card.date}</span>
              <span className={card.tone === "critical" ? "text-sm font-medium text-danger-600" : "text-sm text-ink-muted"}>{t(kind)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
