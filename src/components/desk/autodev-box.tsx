"use client";
// ─── AUTO-DEV box — manual bug report + pipeline status (desk header chip) ───
// A small violet chip in the desk header opens an overlay panel with:
//   • pipeline status — armed / enabled, next sweep, daily cap, open bugs, LLM
//   • a textarea to report a bug straight into AUTO-DEV (POST /api/autodev/report)
//   • recent tracked bugs + the last release note
// The overlay keeps the single-screen 8-agent desk layout untouched.

import { useCallback, useEffect, useRef, useState } from "react";

interface AutodevStatusLite {
  enabled: boolean;
  running: boolean;
  armed: boolean;
  nextRunAt: string | null;
  intervalMin: number;
  runsToday: number;
  maxRunsPerDay: number;
  version: string;
  llm: { url: string; model: string };
  openCount: number;
  bugs: { title: string; status: string; count: number; attempts: number; source: string; lastAt: string }[];
  lastRelease: { version: string; note: string } | null;
  pendingRelease: { version: string; note: string; bugTitle: string } | null;
}

const STATUS_COLOR: Record<string, string> = {
  new: "text-amber-400",
  attempted: "text-sky-400",
  fixed: "text-emerald-400",
  ignored: "text-zinc-500",
};

function nextSweepLabel(nextRunAt: string | null, running: boolean): string {
  if (running) return "cycle running";
  if (!nextRunAt) return "not armed";
  const mins = Math.round((Date.parse(nextRunAt) - Date.now()) / 60_000);
  return mins <= 0 ? "due now" : `in ~${mins}m`;
}

export function AutodevBox() {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<AutodevStatusLite | null>(null);
  const [text, setText] = useState("");
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/autodev/status", { cache: "no-store" });
      if (r.ok) setStatus((await r.json()) as AutodevStatusLite);
    } catch { /* desk offline — keep the last snapshot */ }
  }, []);

  useEffect(() => {
    void load();
    timer.current = setInterval(() => void load(), 30_000);
    return () => { if (timer.current) clearInterval(timer.current); };
  }, [load]);

  const submit = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch("/api/autodev/report", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      const j = (await r.json()) as { ok?: boolean; error?: string; title?: string; deduped?: boolean; kicked?: boolean };
      if (j.ok) {
        setMsg({
          kind: "ok",
          text: `queued: ${j.title ?? "bug"}${j.deduped ? " (deduped)" : ""} — ${j.kicked ? "agent is diagnosing now" : "agent will pick it up on the next sweep"}`,
        });
        setText("");
      } else {
        setMsg({ kind: "err", text: j.error ?? "report rejected" });
      }
    } catch (e) {
      setMsg({ kind: "err", text: e instanceof Error ? e.message : "network error" });
    } finally {
      setBusy(false);
      void load();
    }
  };

  const dot = !status ? "bg-zinc-500" : !status.enabled ? "bg-red-400" : status.running ? "bg-amber-400 pulse-dot" : "bg-emerald-400";

  return (
    <div className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-1 rounded-sm border border-violet-400/30 bg-violet-400/10 px-1.5 py-0.5 text-violet-300 transition-colors hover:bg-violet-400/20"
        title="AUTO-DEV — self-repair pipeline + manual bug report"
        aria-expanded={open}
      >
        <span className={`h-1.5 w-1.5 rounded-full ${dot}`} />
        AUTO-DEV
      </button>

      {open && (
        <div
          className="absolute right-0 top-8 z-50 w-[320px] rounded-md border border-violet-400/25 bg-black/90 font-mono text-[10px] text-zinc-300 shadow-[0_8px_30px_rgba(0,0,0,0.6)] backdrop-blur-md"
          role="dialog"
          aria-label="AUTO-DEV panel"
        >
          {/* header row */}
          <div className="flex items-center justify-between border-b border-white/10 px-2.5 py-1.5">
            <span className="tracking-[0.16em] text-violet-300">AUTO-DEV {status?.version ? `v${status.version}` : ""}</span>
            <button onClick={() => setOpen(false)} className="text-zinc-500 hover:text-zinc-200" aria-label="close panel">✕</button>
          </div>

          {/* pipeline status grid */}
          <div className="grid grid-cols-2 gap-x-3 gap-y-1 px-2.5 py-2 text-zinc-400">
            <div><span className="tracking-[0.14em] text-zinc-500">MODE</span> <span className={status?.enabled ? "font-bold text-emerald-400" : "font-bold text-red-400"}>{status ? (status.enabled ? "ENABLED" : "DISABLED (AUTO_DEV=0)") : "…"}</span></div>
            <div><span className="tracking-[0.14em] text-zinc-500">NEXT SWEEP</span> <span className="font-bold text-zinc-100">{status ? nextSweepLabel(status.nextRunAt, status.running) : "…"}</span></div>
            <div><span className="tracking-[0.14em] text-zinc-500">FIXES TODAY</span> <span className="font-bold text-zinc-100">{status ? `${status.runsToday}/${status.maxRunsPerDay}` : "…"}</span></div>
            <div><span className="tracking-[0.14em] text-zinc-500">OPEN BUGS</span> <span className={`font-bold ${status && status.openCount > 0 ? "text-amber-400" : "text-emerald-400"}`}>{status?.openCount ?? "…"}</span></div>
            <div className="col-span-2 truncate"><span className="tracking-[0.14em] text-zinc-500">LLM</span> <span className="text-zinc-300">{status ? `${status.llm.url} · ${status.llm.model}` : "…"}</span></div>
            {status?.lastRelease && (
              <div className="col-span-2 truncate text-emerald-400/90" title={status.lastRelease.note}>
                LAST: v{status.lastRelease.version} — {status.lastRelease.note}
              </div>
            )}
            {status?.pendingRelease && (
              <div className="col-span-2 truncate text-amber-400/90">PENDING: v{status.pendingRelease.version} — {status.pendingRelease.bugTitle}</div>
            )}
          </div>

          {/* manual bug report */}
          <div className="border-t border-white/10 px-2.5 py-2">
            <div className="mb-1 tracking-[0.14em] text-zinc-500">REPORT A BUG</div>
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") void submit(); }}
              placeholder="Describe the bug — paste the error text or a stack trace. The agent will diagnose, patch, build+test, ship and post a release note to Telegram."
              rows={3}
              className="w-full resize-none rounded-sm border border-white/10 bg-white/[0.04] px-2 py-1.5 text-[10px] leading-relaxed text-zinc-200 outline-none placeholder:text-zinc-600 focus:border-violet-400/40"
            />
            <div className="mt-1.5 flex items-center gap-2">
              <button
                onClick={() => void submit()}
                disabled={busy || !text.trim()}
                className="rounded-sm border border-violet-400/40 bg-violet-400/15 px-2 py-1 font-bold tracking-[0.14em] text-violet-200 transition-colors hover:bg-violet-400/25 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {busy ? "SENDING…" : "REPORT BUG"}
              </button>
              <span className="text-zinc-600">⌘/Ctrl+↵</span>
            </div>
            {msg && (
              <div className={`mt-1.5 leading-relaxed ${msg.kind === "ok" ? "text-emerald-400" : "text-red-400"}`} role="status">
                {msg.text}
              </div>
            )}
          </div>

          {/* recent tracked bugs */}
          {status && status.bugs.length > 0 && (
            <div className="max-h-[108px] overflow-y-auto border-t border-white/10 px-2.5 py-2 desk-scroll">
              <div className="mb-1 tracking-[0.14em] text-zinc-500">TRACKED ({status.bugs.length})</div>
              {status.bugs.slice(0, 6).map((b, i) => (
                <div key={i} className="flex items-baseline gap-1.5 truncate leading-relaxed">
                  <span className={`shrink-0 ${STATUS_COLOR[b.status] ?? "text-zinc-400"}`}>{b.status}</span>
                  <span className="truncate text-zinc-300" title={b.title}>{b.title}</span>
                  <span className="shrink-0 text-zinc-600">×{b.count}{b.source === "manual" ? " ·manual" : ""}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
