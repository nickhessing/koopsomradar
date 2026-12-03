import type { Metadata, Viewport } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import { Providers } from "@/components/providers";
import { Navbar } from "@/components/layout/navbar";
import { MobileBottomNav } from "@/components/layout/mobile-bottom-nav";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  weight: ["400", "500", "600", "700"],
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains-mono",
  weight: ["400", "500", "600", "700"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "KoopsomRadar — Kadastrale Kaart & Koopsommen",
  description:
    "Zoek Nederlandse steden, wijken, postcodes en percelen op een snelle interactieve kaart, volg kadastrale mutaties en bekijk direct koopsommen.",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "KoopsomRadar",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#ffffff",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="nl" className={`${inter.variable} ${jetbrainsMono.variable}`}>
      <body className="min-h-[100dvh] bg-white text-slate-900 antialiased selection:bg-blue-100 selection:text-blue-900">
        <Providers>
          <Navbar />
          {children}
          <MobileBottomNav />
        </Providers>
      </body>
    </html>
  );
}
