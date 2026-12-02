"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Activity, AlertTriangle, RefreshCw, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { buildCommandBrief } from "@/lib/command-brief";

interface EngineSnapshot {
  synced: boolean;
  syncedAt: number | null;
  cfg?: { on?: boolean };
  live?: { on?: boolean };
  cycle?: { lastAt: number; status: string; nextAt: number };
  llmLast?: {
    symbol: string;
    interval: string;
    side: string;
    verdict: string;
    reason: string;
    at: number;
  } | null;
  workers?: { pool: number; bundled: boolean };
  jobs?: Array<{ state: "queued" | "running" | "done" | "failed" }>;
  error?: string;
}

interface OpenResponse {
  open?: { symbol?: string; side?: string } | null;
  opens?: Array<{ symbol?: string; side?: string }>;
}

function relativeTime(at: number | null): string {
  if (!at) return "Waiting";
  const delta = at - Date.now();
  if (delta <= 0) return "Due now";
  const minutes = Math.ceil(delta / 60_000);
  if (minutes < 60) return `~${minutes}m`;
  return `~${Math.round(minutes / 60)}h`;
}

function ageLabel(at: number | null): string {
  if (!at) return "No recent result";
  const minutes = Math.max(0, Math.floor((Date.now() - at) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  return `${Math.floor(minutes / 60)}h ago`;
}

export function CommandBrief({ dryOn, liveOn }: { dryOn: boolean; liveOn: boolean }) {
  const [engine, setEngine] = useState<EngineSnapshot | null>(null);
  const [open, setOpen] = useState<OpenResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setRefreshing(true);
    try {
      const [engineRes, openRes] = await Promise.all([
        fetch("/api/engine", { cache: "no-store" }),
        fetch("/api/autotrade?part=open", { cache: "no-store" }),
      ]);
      if (engineRes.ok) setEngine((await engineRes.json()) as EngineSnapshot);
      if (openRes.ok) setOpen((await openRes.json()) as OpenResponse);
    } catch {
      setEngine((current) => current ?? { synced: false, syncedAt: null, error: "unavailable" });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    const initial = window.setTimeout(() => void load(), 0);
    const id = window.setInterval(() => void load(), 15_000);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(id);
    };
  }, [load]);

  const opens = useMemo(() => open?.opens ?? (open?.open ? [open.open] : []), [open]);
  const firstOpen = opens[0] ?? null;
  const brief = buildCommandBrief({
    synced: engine?.synced === true,
    engineOn: engine?.cfg?.on === true || dryOn,
    liveOn,
    openCount: opens.length,
    openSymbol: firstOpen?.symbol ?? null,
    openSide: firstOpen?.side ?? null,
    nextCycleAt: engine?.cycle?.nextAt ?? null,
    cycleStatus: engine?.cycle?.status ?? "",
    llmVerdict: engine?.llmLast?.verdict ?? null,
    llmReason: engine?.llmLast?.reason ?? null,
    llmAt: engine?.llmLast?.at ?? null,
    workerCount: engine?.workers?.pool ?? 0,
    activeJobs: engine?.jobs?.filter((job) => job.state === "queued" || job.state === "running").length ?? 0,
  });

  const stateStyle =
    brief.state === "running"
      ? "border-emerald-800/60 bg-emerald-950/20"
      : brief.state === "waiting"
        ? "border-amber-800/60 bg-amber-950/15"
        : brief.state === "stopped"
          ? "border-zinc-700/60 bg-zinc-950/40"
          : "border-rose-800/60 bg-rose-950/15";

  return (
    <section className={`rounded-xl border px-4 py-3 ${stateStyle}`} aria-live="polite">
      <div className="flex items-start gap-3">
        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-black/20">
          {brief.state === "unavailable" ? <AlertTriangle className="h-4 w-4 text-rose-400" /> : brief.state === "stopped" ? <ShieldCheck className="h-4 w-4 text-zinc-400" /> : <Activity className="h-4 w-4 text-emerald-400" />}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[12px] font-bold uppercase tracking-[0.16em] text-zinc-200">Command Brief</h2>
            <span className="rounded-md border border-white/10 px-1.5 py-0.5 font-mono text-[9px] uppercase text-zinc-400">{liveOn ? "LIVE" : "DRY-RUN"}</span>
            <span className="rounded-md border border-white/10 px-1.5 py-0.5 font-mono text-[9px] uppercase text-zinc-400">{brief.state}</span>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-zinc-300">{loading ? "Loading the latest engine state..." : brief.attention}</p>
        </div>
        <Button type="button" size="sm" variant="ghost" onClick={() => void load()} disabled={refreshing} className="h-7 shrink-0 px-2 text-zinc-500 hover:text-zinc-200" aria-label="Refresh command brief">
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
        </Button>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2 border-t border-white/5 pt-2 sm:grid-cols-4">
        <div>
          <p className="text-[9px] uppercase tracking-wide text-zinc-600">Open risk</p>
          <p className="mt-0.5 text-[11px] font-semibold text-zinc-200">{opens.length > 0 ? `${opens.length} · ${firstOpen?.symbol ?? "position"} ${firstOpen?.side ?? ""}` : "Clear"}</p>
        </div>
        <div>
          <p className="text-[9px] uppercase tracking-wide text-zinc-600">Next cycle</p>
          <p className="mt-0.5 font-mono text-[11px] text-zinc-200">{relativeTime(engine?.cycle?.nextAt ?? null)}</p>
        </div>
        <div>
          <p className="text-[9px] uppercase tracking-wide text-zinc-600">Latest gate</p>
          <p className="mt-0.5 truncate text-[11px] text-zinc-300" title={engine?.llmLast?.reason}>{engine?.llmLast ? `${engine.llmLast.verdict} · ${ageLabel(engine.llmLast.at)}` : "No result"}</p>
        </div>
        <div>
          <p className="text-[9px] uppercase tracking-wide text-zinc-600">Workers</p>
          <p className="mt-0.5 font-mono text-[11px] text-zinc-200">{engine?.workers ? `${engine.workers.pool} · ${engine.workers.bundled ? "bundled" : "node"}` : "Unknown"}</p>
        </div>
      </div>
    </section>
  );
}
