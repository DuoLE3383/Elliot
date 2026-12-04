"use client";
 export function WyckoffSchematic(props: any) {
  return (
    <div className="rounded-md border border-white/10 bg-black/40 p-3">
      <div>WYCKOFF SCHEMATIC</div>
      <div className="text-xs text-zinc-500">Automatic Accumulation / Distribution detection</div>
      <div className="mt-2"><span className="rounded-full border border-red-400/40 px-2 py-0.5">DIST Phase B (ST)</span></div>
      <div className="mt-2 grid grid-cols-2 gap-2 text-xs"><div><div>STRUCTURE</div><div>DIST Phase B (ST)</div><div>Recent events B (ST)</div></div><div><div>RSI 14</div><div>56.44</div><div>Neutral</div></div><div><div>VOLUME</div><div>0.94x</div><div>Normal</div></div><div><div>TREND EMA</div><div>Bullish EMA</div><div>EMA89 955.17</div><div>EMA200 950.08</div></div></div>
      <div className="mt-2 text-xs">RECENT EVENTS</div>
      <div className="flex gap-2 text-xs"><span>ST 12/04 08:27</span><span>AR 12/04 08:20</span><span>BC 12/04 08:09</span></div>
      <div className="mt-2 text-xs text-zinc-500">SC AR ST Spring SOS LPS = accumulation. BC AR UT SOW LPSY = distribution.</div>
    </div>
  );
}
