import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { JetBrains_Mono, Rubik } from "next/font/google";
import { appConfig } from "@/lib/app-config";
import "./globals.css";

// Render per request so branding env vars set on the server apply everywhere,
// including pages Next.js would otherwise pre-render at build time.
export const dynamic = "force-dynamic";

const rubik = Rubik({
  variable: "--font-rubik",
  subsets: ["latin"],
});

const jetbrains = JetBrains_Mono({
  variable: "--font-jetbrains",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: { default: appConfig.appName, template: `%s · ${appConfig.appName}` },
  description: appConfig.description,
  icons: {
    apple: "/icons/apple-touch-icon.png",
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: appConfig.appName,
  },
};

/**
 * iOS Safari zooms the page into any focused field whose text is under 16px.
 * On Apple devices, maximum-scale=1 stops that zoom-on-focus; Safari has
 * ignored it for pinch gestures since iOS 10, so people can still pinch-zoom.
 * Other platforms are left alone: Android Chrome doesn't zoom on focus, and
 * there maximum-scale would block pinch-zoom. iPads request desktop pages
 * with a Mac user agent, and desktop Safari ignores the viewport tag, so
 * matching "Macintosh" is harmless.
 */
export async function generateViewport(): Promise<Viewport> {
  const userAgent = (await headers()).get("user-agent") ?? "";
  const apple = /iPhone|iPad|iPod|Macintosh/.test(userAgent);
  return { width: "device-width", initialScale: 1, ...(apple ? { maximumScale: 1 } : {}) };
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${rubik.variable} ${jetbrains.variable}`}>
      <body className="min-h-dvh antialiased">{children}</body>
    </html>
  );
}
