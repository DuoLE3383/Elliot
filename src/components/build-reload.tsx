"use client";

// ─── BuildReload — tab open lau ngay luon chay correct bundle new most ────────────
// Toan bo vong lap auto (TOP-coin broadcast 5 phut, universe 8h, stats, cycle)
// live in TAB TRINH DUYET, not must in process pm2. Vi the when server
// is `npm run build && pm2 restart`, tab old still giu JS bundle old in RAM
// and cu tiep tuc gui template old — correct error "already sua template that Telegram still
// bao ban old". Va: layout nuong build id enter HTML luc build
// (<meta name="elliott-build">), component this hoi /api/build-id (runtime) each
// 10 phut; hai id different nhau → tab tu reload MOT lan to nhan bundle new.
import { useEffect } from "react";

const POLL_MS = 10 * 60_000;
const FIRST_POLL_DELAY_MS = 15_000;

export default function BuildReload() {
  useEffect(() => {
    if (process.env.NODE_ENV === "development") return; // dev already has hot reload
    const mine = document.querySelector('meta[name="elliott-build"]')?.getAttribute("content") ?? "";
    if (!mine) return; // not has marker → not has gi to so sanh, not reload mu
    let dead = false;

    const poll = async () => {
      try {
        const res = await fetch("/api/build-id", { cache: "no-store" });
        if (!res.ok) return;
        const { id } = (await res.json()) as { id?: string };
        if (dead || !id || id === "unknown" || id === mine) return;
        try {
          const key = "utp.build.reloaded";
          if (sessionStorage.getItem(key) === id) return; // already reload cho build this roi
          sessionStorage.setItem(key, id);
        } catch {
          // storage is block — still reload (guard thoi that)
        }
        console.log(`[build-reload] ${mine} → ${id} — reload page to get new bundle`);
        setTimeout(() => location.reload(), 800);
      } catch {
        // server in progress restart/chap chon — doi lan poll after
      }
    };

    const first = setTimeout(() => void poll(), FIRST_POLL_DELAY_MS);
    const iv = window.setInterval(() => void poll(), POLL_MS);
    return () => {
      dead = true;
      clearTimeout(first);
      window.clearInterval(iv);
    };
  }, []);
  return null;
}
