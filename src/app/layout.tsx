import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import "./globals.css";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "TaCos",
  description: "Agent-first issue tracking for teams",
  icons: {
    icon: "/brand/otter-line.png",
    apple: "/brand/otter-line.png",
  },
  appleWebApp: {
    capable: true,
    title: "TaCos",
    statusBarStyle: "default",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
  themeColor: "#ffffff",
};

const LOCALE_INIT_SCRIPT = `(function(){try{var d=document.documentElement;var m=document.cookie.match(/(?:^|; )tacos_locale=(zh|en)(?:;|$)/);var l=m?m[1]:(/^zh\\b/i.test(navigator.language||"")?"zh":"en");d.lang=l==="zh"?"zh-CN":"en";d.dataset.platform=/Mac|iPhone|iPad|iPod/i.test(navigator.platform||navigator.userAgent||"")?"mac":"other";}catch(e){}})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // The desktop shell tags <html> with data-desktop before React hydrates.
    <html
      lang="en"
      className={`${inter.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: LOCALE_INIT_SCRIPT }} />
      </head>
      <body className="h-full">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[120] focus:rounded-lg focus:border focus:border-border-strong focus:bg-bg focus:px-3 focus:py-1.5 focus:text-small focus:font-medium focus:text-text focus:shadow-[var(--shadow-popover)]"
        >
          Skip to content
        </a>
        {children}
      </body>
    </html>
  );
}
