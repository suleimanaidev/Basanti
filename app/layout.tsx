import type { Metadata } from "next";
import { Geist, Geist_Mono, Noto_Nastaliq_Urdu } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

// Urdu / Arabic script so بسنتی renders properly everywhere (no tofu).
const notoUrdu = Noto_Nastaliq_Urdu({
  variable: "--font-urdu",
  subsets: ["arabic"],
  weight: ["400", "500", "700"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "Basanti — Voice Assistant",
  description: "Basanti, a friendly voice assistant that speaks Urdu & English.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="ur"
      dir="ltr"
      className={`${geistSans.variable} ${geistMono.variable} ${notoUrdu.variable} h-full antialiased`}
    >
      <body className="h-full m-0 p-0 overflow-hidden">
        {/* System emoji + Noto fallbacks so glyphs (emoji, Urdu, symbols)
            never render as tofu boxes — Geist only ships Latin glyphs. */}
        <style>{`*{font-family:var(--font-geist-sans),Arial,Helvetica,sans-serif,"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji","Noto Sans Symbols 2",sans-serif;}[dir="rtl"],.font-urdu{font-family:var(--font-urdu),var(--font-geist-sans),"Noto Nastaliq Urdu",serif;}`}</style>
        {children}
      </body>
    </html>
  );
}
