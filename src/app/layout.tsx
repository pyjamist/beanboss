import type { Metadata } from "next";
import { DM_Sans, Anybody, Geist_Mono } from "next/font/google";
import "./globals.css";

// BeanBoss UI Style Guide §3.1 - three faces, self-hosted at build time via
// next/font (no runtime webfont fetch, no unstyled-font flash):
//   DM Sans    → UI / body / controls          (--font-sans)
//   Anybody    → restrained brand / display    (--font-display)
//   Geist Mono → technical metadata (keys,     (--font-mono)
//                timestamps, counts, labels)
const dmSans = DM_Sans({ variable: "--font-dm-sans", subsets: ["latin"] });
const anybody = Anybody({ variable: "--font-anybody", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "BeanBoss — Developer Productivity Dashboard",
  description:
    "Track projects, tasks, and recent activity in a local developer productivity dashboard.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  // data-theme is applied imperatively (the preload <script> below applies it
  // before first paint to avoid a flash of the wrong theme, and the theme effect
  // in dashboard.tsx keeps it in sync) and is intentionally not part of React's
  // tree. The server can't know the client's saved/system theme, so the resolved
  // attribute differs between the server HTML and the client DOM when the theme is
  // light. suppressHydrationWarning tells React that expected <html> attribute
  // difference is not a bug.
  return (
    <html
      lang="en"
      className={`${dmSans.variable} ${anybody.variable} ${geistMono.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <body className="min-h-full flex flex-col bg-bg">
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var t=localStorage.getItem("beanboss.theme")||"system";var l=t==="light"||(t==="system"&&window.matchMedia("(prefers-color-scheme: light)").matches);if(l){document.documentElement.setAttribute("data-theme","light");}}catch(e){}})();`,
          }}
        />
        {children}
      </body>
    </html>
  );
}
