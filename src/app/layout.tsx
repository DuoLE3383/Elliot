import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { readFileSync } from "fs";
import path from "path";
import "./globals.css";
import { Toaster } from "@/components/ui/toaster";
import BuildReload from "@/components/build-reload";
import { TechBackground } from "@/components/tech-background";

// Build marker — prebuild write public/build-id.txt cho MOI lan build; id is
// Baked into the HTML at build time on the line below. BuildReload (client) compares it with
// /api/build-id (runtime) and tu reload tab old → template/code new luon toi
// tay tab in progress open that not need F5 tay (chua tan goc error "sua template that
// Telegram still bao ban old" — broadcast live in tab, not must in pm2).
function readBuildId(): string {
  try {
    return readFileSync(path.join(process.cwd(), "public", "build-id.txt"), "utf8").trim() || "dev";
  } catch {
    return "dev";
  }
}
const BUILD_ID = readBuildId();

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Elliott — Paper Trading Terminal",
  description:
    "Elliott — UT Bot paper trading with SMA gate. A reversal signal closes the current position and opens a new one in the opposite direction.",
  keywords: ["Elliott", "UT Bot", "paper trading", "Binance", "reversal", "SMA gate"],
  icons: {
    icon: "/elliott.svg",
  },
  other: { "elliott-build": BUILD_ID },
};

// Mobile browser chrome matches the terminal background colour (0.2.83: navy
// circuit-tech #020617 — the animated TechBackground paints the same base).
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#020617",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased bg-[#020617] text-foreground`}
      >
        {/* 0.2.83 — nen circuit-tech dong (mach cyan + pixel + why) cho MOI trang;
            z-[-1] + trang to root in suot should noi dung luon de up nen */}
        <TechBackground />
        {children}
        {/* 0.2.91 — build id NHIN THAY above moi trang: prebuild write
            public/build-id.txt = v{version}-{git sha}-{stamp} MOI lan build →
            badge tu correct ban when deploy, het doan "tab in progress chay ban nao"
            (before here id only nam in meta an elliott-build). */}
        <div
          className="fixed bottom-1 right-2 z-[70] select-none font-mono text-[9px] leading-none text-zinc-600"
          title={`build ${BUILD_ID} — matches /api/build-id when the server runs this version`}
        >
          {BUILD_ID}
        </div>
        <BuildReload />
        <Toaster />
      </body>
    </html>
  );
}
