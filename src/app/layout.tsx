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
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#141414" },
  ],
};

const LOCALE_INIT_SCRIPT = `(function(){try{var m=document.cookie.match(/(?:^|; )tacos_locale=(zh|en)(?:;|$)/);var l=m?m[1]:(/^zh\\b/i.test(navigator.language||"")?"zh":"en");document.documentElement.lang=l==="zh"?"zh-CN":"en";}catch(e){}})();`;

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
      <body className="h-full">{children}</body>
    </html>
  );
}
