import type { Metadata, Viewport } from "next";
import { NextIntlClientProvider } from "next-intl";
import { cookies, headers } from "next/headers";
import { preconnect } from "react-dom";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { Noto_Sans } from "next/font/google";
import { APP_START_SCRIPT } from "@/features/native/start-script";
import { withoutOffice } from "@/messages";
import { OfflineCover } from "@/features/native/offline-cover";
import { NativeApp } from "@/features/native/native-app";
import { APP_COOKIE, APP_USER_AGENT_MARK, isAppRequest } from "@/lib/native/app";
import { ToastProvider } from "@/components/ui/toast";
import { ViewportGuard } from "@/components/ui/viewport-guard";
import { publicEnv } from "@/lib/env";
import { BUILD } from "@/lib/build";
import { asTextSize, DARK_BARS, DEFAULT_TEXT_SIZE, LIGHT_BARS, PREFS_SCRIPT, TEXT_SIZE_COOKIE } from "@/lib/display-prefs";
import { DEFAULT_THEME, isTheme, THEME_COOKIE, themeIsDark } from "@/lib/theme";
import "@/styles/globals.css";

/**
 * The one typeface of the portal, as on an official site: Noto Sans carries
 * the whole Tajik alphabet (ғ ҷ қ ӣ ӯ ҳ), Russian and English, so no word
 * ever changes font half-way. Headings differ from text by weight and size,
 * not by another face.
 */
const notoSans = Noto_Sans({
  subsets: ["latin", "latin-ext", "cyrillic", "cyrillic-ext"],
  display: "swap",
  variable: "--font-noto-sans",
});

/** The canvas by day and by night: the browser's and the phone's bars take it, so they belong to the page. */

// Zoom is never disabled (WCAG 1.4.4, SEC-016).
export async function generateViewport(): Promise<Viewport> {
  const cookieTheme = (await cookies()).get(THEME_COOKIE)?.value;
  const dark = themeIsDark(isTheme(cookieTheme) ? cookieTheme : DEFAULT_THEME);
  return {
    width: "device-width",
    initialScale: 1,
    // Zoom in as much as you like; never out. A phone zooms a page out on its
    // own when anything stands past the right edge, and then it stays shrunk.
    minimumScale: 1,
    viewportFit: "cover",
    // The keyboard shrinks the page rather than covering it, so a chat's
    // composer stays above the keyboard on Android as it does on an iPhone.
    interactiveWidget: "resizes-content",
    // A theme that follows the device leaves the colour to the device too.
    themeColor:
      dark === null
        ? [
            { media: "(prefers-color-scheme: light)", color: LIGHT_BARS },
            { media: "(prefers-color-scheme: dark)", color: DARK_BARS },
          ]
        : dark
          ? DARK_BARS
          : LIGHT_BARS,
  };
}

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("common");
  const locale = await getLocale();
  const base = publicEnv.NEXT_PUBLIC_APP_URL;
  return {
    // Absolute URLs for social previews; relative metadata stays relative without it.
    metadataBase: base ? new URL(base) : null,
    title: { default: t("platformName"), template: `%s · ${t("platformName")}` },
    description: t("platformDescription"),
    applicationName: t("platformName"),
    formatDetection: { telephone: false },
    robots: { index: true, follow: true },
    openGraph: {
      type: "website",
      siteName: t("platformName"),
      title: t("platformName"),
      description: t("platformDescription"),
      locale,
    },
  };
}

/** Marks the page as an app when the device says it is one, whatever the User-Agent. */
const APP_MARK_SCRIPT =
  "(function(){try{var d=document.documentElement,u=navigator.userAgent||'';" +
  // The app itself (not a site added to the home screen) leaves its cookie,
  // so every page the server draws for it afterwards is drawn as the app's.
  `var app=!!window.Capacitor||u.indexOf('${APP_USER_AGENT_MARK}')>=0;` +
  `if(app&&document.cookie.indexOf('${APP_COOKIE}=1')<0)document.cookie='${APP_COOKIE}=1; Path=/; Max-Age=31536000; SameSite=Lax'+(location.protocol==='https:'?'; Secure':'');` +
  "if(d.hasAttribute('data-app'))return;" +
  "if(app||navigator.standalone||matchMedia('(display-mode: standalone)').matches||matchMedia('(display-mode: fullscreen)').matches)" +
  "d.setAttribute('data-app','')}catch(e){}})()";

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const locale = await getLocale();
  const messages = await getMessages();
  const t = await getTranslations("common");

  // Read before a byte of HTML is sent, so the page arrives already painted in
  // the chosen theme. A theme applied afterwards by a script is a white flash
  // on every navigation for somebody who chose the dark one.
  const cookieTheme = (await cookies()).get(THEME_COOKIE)?.value;
  const theme = isTheme(cookieTheme) ? cookieTheme : DEFAULT_THEME;
  // And the size of the type, one of ten steps (settings; lib/display-prefs.ts).
  const textSize = asTextSize((await cookies()).get(TEXT_SIZE_COOKIE)?.value);
  const requestHeaders = await headers();
  const userAgent = requestHeaders.get("user-agent");
  const inApp = isAppRequest(userAgent, (await cookies()).get(APP_COOKIE)?.value);
  // The database's address is greeted while the page is still arriving, so
  // the first live update, photo or chat message does not wait for the
  // handshake — on a slow line that is the better part of a second.
  preconnect(publicEnv.NEXT_PUBLIC_SUPABASE_URL, { crossOrigin: "anonymous" });

  return (
    <html
      lang={locale}
      data-theme={theme}
      data-text-size={textSize === DEFAULT_TEXT_SIZE ? undefined : textSize}
      // Inside the phone app: taps are answered as in an app (globals.css).
      data-app={inApp ? "" : undefined}
      // Inside the native Android app, a section it still shows from the site
      // sits under the app's own bars: the site draws none of its own.
      data-native={userAgent?.includes("MTMU7Native") ? "" : undefined}
      // Which version of the site drew this page: a pull at the top takes a
      // newer one when there is one (page-installer.tsx).
      data-build={BUILD}
      // APP_MARK_SCRIPT may add data-app before React sees the page.
      suppressHydrationWarning
      className={notoSans.variable}
    >
      <body className="min-h-dvh">
        {/* An app the User-Agent does not name — a build from before it was
            marked, or the site installed on the home screen — is an app all
            the same: no foot with "install the app" inside it. */}
        <script nonce={requestHeaders.get("x-nonce") ?? undefined} dangerouslySetInnerHTML={{ __html: APP_MARK_SCRIPT }} />
        {/* The theme and type size as they are now, over a page drawn before they changed (display-prefs.ts). */}
        <script nonce={requestHeaders.get("x-nonce") ?? undefined} dangerouslySetInnerHTML={{ __html: PREFS_SCRIPT }} />
        {/* The phone app's splash goes the moment the page is there (start-script.ts). */}
        {inApp ? <script nonce={requestHeaders.get("x-nonce") ?? undefined} dangerouslySetInnerHTML={{ __html: APP_START_SCRIPT }} /> : null}
        <a href="#main" className="skip-link">
          {t("skipToContent")}
        </a>
        {/* Without the office's words: its pages are sent those themselves (office-words.tsx). */}
        <NextIntlClientProvider locale={locale} messages={withoutOffice(messages)}>
          <ToastProvider>
            {children}
            <NativeApp />
            <OfflineCover />
            <ViewportGuard />
          </ToastProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
