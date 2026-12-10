import type { Metadata, Viewport } from "next";
import { Hanken_Grotesk, JetBrains_Mono } from "next/font/google";
import "./globals.css";
import { RegisterSW } from "@/components/RegisterSW";

// Used on the setup/settings screens (.setup-look) so onboarding feels
// distinct from the trading terminal, which keeps its own fonts.
const hanken = Hanken_Grotesk({
  subsets: ["latin"],
  variable: "--font-hanken",
  weight: ["400", "500", "600", "700", "800"],
  display: "swap",
});
const jbmono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jbmono", display: "swap" });

export const metadata: Metadata = {
  title: "warden — autonomous trading agents for Solana",
  description:
    "Deploy autonomous trading agents that work Solana 24/7 — inside spending caps you set and can see, on a wallet you fund with only what you can afford to lose.",
  manifest: "/manifest.webmanifest",
  applicationName: "warden",
  icons: {
    icon: [
      { url: "/favicon.svg", type: "image/svg+xml" },
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
    ],
    apple: "/apple-touch-icon.png",
  },
  appleWebApp: {
    capable: true,
    title: "warden",
    // The status bar sits over the app in standalone mode, so it has to match
    // the dashboard's own background or it reads as a white bar on dark chrome.
    statusBarStyle: "black-translucent",
  },
};

export const viewport: Viewport = {
  themeColor: "#0a0d12",
  // `viewport-fit=cover` lets the layout reach under the notch; the CSS then
  // pays that back with safe-area padding, which is why both halves are needed.
  viewportFit: "cover",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${hanken.variable} ${jbmono.variable}`}>
      {/* suppressHydrationWarning ONLY affects this element's own attributes, not
          its children — needed because browser extensions (Grammarly, ColorZilla,
          etc.) inject attributes like data-gr-ext-installed / cz-shortcut-listen
          onto <body> before React hydrates, which React otherwise (correctly, but
          uselessly) flags as a mismatch. Real hydration bugs in the actual content
          still surface normally. */}
      <body suppressHydrationWarning>
        {children}
        <RegisterSW />
      </body>
    </html>
  );
}
