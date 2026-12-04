"use client";
import { useEffect, useState } from "react";
export function SessionForecast(props: any) {
  const snap = props.snap ?? null;
  const fc = props.data ?? snap?.forecast ?? null;
  const [verdict, setVerdict] = useState<any>(null);
  useEffect(() => {
    let dead = false;
    fetch("/api/view", { cache: "no-store" }).then((r) => r.json()).catch(() => null).then((j: any) => {
      if (dead || !j) return;
      const d = j.data ?? j;
      const v = d.sessionVerdict ?? d.session ?? d.verdict ?? null;
      if (v) setVerdict(v);
    });
    return () => { dead = true; };
  }, []);
  const score = verdict?.score ?? verdict?.composite ?? null;
  const label = verdict?.verdict ?? verdict?.label ?? verdict?.bias ?? (fc ? "LIVE" : "LOADING");
  const factors: any[] = Array.isArray(verdict?.factors) ? verdict.factors : Array.isArray(verdict?.detail) ? verdict.detail : [];
  return (
    <div className="desk-scroll flex min-h-0 flex-1 flex-col overflow-y-auto rounded-md border border-white/10 bg-black/40 p-2 text- leading-">
      <div className="flex items-center justify-between"><span>SESSION FORECAST</span><span className="text-[8.5px] text-[8.5px]zinc-500">{fc ? "LIVE" : "LOADING"}</span></div>
      <div className="mt-1.5 flex items-center gap-2"><span className="rounded-full border border-white/20 bg-white/5 px-2 py-0.5 text-[8.5px] text-[8.5px]zinc-200">{String(label)}</span><span className="text-[8.5px] text-[8.5px]zinc-300">{score !== null && score !== undefined ? "score " + String(score) : ""} {verdict?.edge !== undefined && verdict?.edge !== null ? "edge " + String(verdict.edge) : ""}</span></div>
      {fc ? (
        <div className="mt-1.5 space-y- text-[8.5px] text-[8.5px]zinc-300">
          <div className="flex justify-between"><span>Coverage</span><span>{Number(fc.coveragePct ?? 0).toFixed(1)} pct · {fc.coverageN ?? 0}/{fc.coverageTotal ?? 0}</span></div>
          <div className="flex justify-between"><span>Open now</span><span>{Array.isArray(fc.openNow) && fc.openNow.length ? fc.openNow.join("+") : "—"}</span></div>
          <div className="flex justify-between"><span>Next session</span><span>{fc.nextName ?? "—"} in {fc.nextInMin ?? 0}m</span></div>
        </div>
      ) : null}
      {factors.length ? (
        <div className="mt-1.5 space-y- text-[8.5px] text-[8.5px]zinc-400">
          {factors.slice(0, 10).map((f: any, i: number) => (
            <div key={i} className="flex justify-between gap-2"><span className="truncate">{String(f.name ?? f.k ?? f.label ?? "factor")}</span><span className="shrink-0">{String(f.value ?? f.v ?? f.score ?? "")}</span></div>
          ))}
        </div>
      ) : (
        <div className="mt-1.5 text-[8.5px][8.5px] text-[8.5px]zinc-500">{verdict ? String(verdict.reason ?? verdict.note ?? "") : "Dang doc verdict that tu /api/view, khong dung so cung."}</div>
      )}
      <div className="mt-1.5 text-[8.5px][8.5px] text-[8.5px]zinc-500">Composite tu verdict that, khong phai so cung -51.</div>
    </div>
  );
}
