/**
 * The two themes a person can choose: the light one, which every first visit
 * opens on, and the dark one. A school's portal is a public service, not a
 * place for a palette per taste; every page is the same set of tokens, so
 * components ask for `bg-surface` and `text-ink` and get the theme's values.
 * A cookie naming a theme that is no longer offered falls back to the light.
 */
export const THEMES = ["day", "night"] as const;

export type Theme = (typeof THEMES)[number];

export const DEFAULT_THEME: Theme = "day";

export function isTheme(value: unknown): value is Theme {
  return typeof value === "string" && (THEMES as readonly string[]).includes(value);
}

/** The cookie the root layout reads before the first byte of HTML is sent. */
export const THEME_COOKIE = "theme";

/** Whether a theme is dark, for the browser chrome and for `color-scheme`. */
export function themeIsDark(theme: Theme): boolean | null {
  return theme === "night";
}
