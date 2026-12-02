"use client";

// ─── AppHeader — thanh nav dan trang dung chung cho CA 5 trang (Home · Analytics
// · Arena · AI Lab · AI Revolution). Moi trang nhung thanh this o mep above same;
// header rieng of trang (terminal bar / console bar / APM bar) nam ngay below,
// sticky top-9 to not de up nhau. Active theo pathname — giong NAV of
// AutoSidebar (/auto) to nav dong bo toan app.

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Activity, LineChart, Swords, BrainCircuit, Bot } from "lucide-react";
import { ElliottLogo } from "@/components/logo";

const NAV = [
  { href: "/", key: "Home", icon: Activity },
  { href: "/stats", key: "Analytics", icon: LineChart },
  { href: "/arena", key: "Arena", icon: Swords },
  { href: "/ai", key: "AI Lab", icon: BrainCircuit },
  { href: "/auto", key: "AI Revolution", icon: Bot },
] as const;

export function AppHeader() {
  const pathname = usePathname();
  return (
    <nav
      aria-label="Main"
      className="sticky top-0 z-50 flex h-9 shrink-0 items-center gap-1 border-b border-zinc-800/70 bg-[#020617]/85 px-2 backdrop-blur sm:px-3"
    >
      {/* logo o GIUA thanh nav (correct cho khung do user ve) — lg new du cho cho
          5 link + logo between; mobile still only 5 icon. Van only 1 logo/trang: cac
          trang noi dung (terminal/console bar) not nhac lai badge this */}
      <div className="pointer-events-none absolute inset-y-0 left-1/2 z-10 hidden -translate-x-1/2 items-center lg:flex">
        <Link
          href="/"
          className="pointer-events-auto flex items-center gap-1.5 rounded-md px-2 py-1 hover:bg-zinc-900"
          title="Elliott — Home"
        >
          <ElliottLogo className="h-5 w-5" />
          <span className="hidden bg-gradient-to-r from-emerald-300 via-teal-200 to-emerald-400 bg-clip-text text-[11px] font-black tracking-[0.22em] text-transparent drop-shadow-[0_0_7px_rgba(16,185,129,0.45)] xl:inline">
            ELLIOTT
          </span>
        </Link>
      </div>
      {NAV.map((item) => {
        const active = pathname === item.href;
        const Icon = item.icon;
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={`flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium transition-colors sm:px-2.5 sm:text-xs ${
              active
                ? "bg-zinc-800/80 text-emerald-400"
                : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
            }`}
          >
            <Icon className={`h-3.5 w-3.5 shrink-0 ${active ? "text-emerald-400" : "text-zinc-500"}`} />
            {/* mobile: only icon — 5 link vua man hinh 390px */}
            <span className="hidden sm:inline">{item.key}</span>
          </Link>
        );
      })}
    </nav>
  );
}
