"use client";

// Circular feedback map with deterministic geometry for matching server/client renders.

export type PipeTone =
  | "cyan"
  | "sky"
  | "violet"
  | "amber"
  | "emerald"
  | "rose"
  | "orange"
  | "indigo"
  | "fuchsia"
  | "blue"
  | "teal"
  | "zinc";

export interface PipeNodeDef {
  /** id muc tieu when bam (element id tram / hanh dong dac biet of trang) */
  id: string;
  label: string;
  sub?: string;
  tone: PipeTone;
  /** in progress suy dien/xu ly → node glow + halo + line enter no xung fast */
  active?: boolean;
  /** not yet has du lieu → mo di */
  dim?: boolean;
}

/** mau hex each tone — SVG need gia tri tho cho stroke/fill/drop-shadow */
const C: Record<PipeTone, string> = {
  cyan: "#22d3ee",
  sky: "#38bdf8",
  violet: "#a78bfa",
  amber: "#fbbf24",
  emerald: "#34d399",
  rose: "#fb7185",
  orange: "#fb923c",
  indigo: "#818cf8",
  fuchsia: "#e879f9",
  blue: "#60a5fa",
  teal: "#2dd4bf",
  zinc: "#a1a1aa",
};

const NW = 220;
const NH = 70;
const W = 1000;
const H = 650;
const CX = W / 2;
const CY = H / 2;
const RX = 340;
const RY = 235;

interface Conn {
  d: string;
  col: string;
  hot: boolean;
  arrow: string;
}

function edgePoint(origin: { x: number; y: number }, target: { x: number; y: number }) {
  const dx = target.x - origin.x;
  const dy = target.y - origin.y;
  const scale = Math.min(
    dx === 0 ? Number.POSITIVE_INFINITY : NW / 2 / Math.abs(dx),
    dy === 0 ? Number.POSITIVE_INFINITY : NH / 2 / Math.abs(dy),
  );
  return { x: origin.x + dx * scale, y: origin.y + dy * scale };
}

export function PipeMap({
  nodes,
  onNodeClick,
  hint,
}: {
  nodes: PipeNodeDef[];
  onNodeClick?: (id: string) => void;
  hint?: string;
}) {
  const n = nodes.length;
  const step = n > 0 ? (Math.PI * 2) / n : 0;
  const pos = nodes.map((_, i) => {
    const angle = -Math.PI / 2 + i * step;
    return {
      x: CX + RX * Math.cos(angle),
      y: CY + RY * Math.sin(angle),
      angle,
    };
  });

  const conns: Conn[] = [];
  if (n > 1) {
    for (let i = 0; i < n; i++) {
      const next = (i + 1) % n;
      const from = pos[i];
      const to = pos[next];
      const fromEdge = edgePoint(from, to);
      const toEdge = edgePoint(to, from);
      const tangent = (angle: number) => {
        const x = -RX * Math.sin(angle);
        const y = RY * Math.cos(angle);
        const length = Math.hypot(x, y);
        return { x: x / length, y: y / length };
      };
      const fromTangent = tangent(from.angle);
      const toTangent = tangent(from.angle + step);
      const handle = Math.min(92, Math.hypot(to.x - from.x, to.y - from.y) * 0.3);
      const control1 = { x: fromEdge.x + fromTangent.x * handle, y: fromEdge.y + fromTangent.y * handle };
      const control2 = { x: toEdge.x - toTangent.x * handle, y: toEdge.y - toTangent.y * handle };
      const directionLength = Math.hypot(toEdge.x - control2.x, toEdge.y - control2.y) || 1;
      const direction = { x: (toEdge.x - control2.x) / directionLength, y: (toEdge.y - control2.y) / directionLength };
      const arrowBase = { x: toEdge.x - direction.x * 13, y: toEdge.y - direction.y * 13 };
      const normal = { x: -direction.y * 5, y: direction.x * 5 };
      const col = C[nodes[next].tone];

      conns.push({
        d: `M ${fromEdge.x} ${fromEdge.y} C ${control1.x} ${control1.y}, ${control2.x} ${control2.y}, ${toEdge.x} ${toEdge.y}`,
        col,
        hot: !!nodes[next].active,
        arrow: `${toEdge.x},${toEdge.y} ${arrowBase.x + normal.x},${arrowBase.y + normal.y} ${arrowBase.x - normal.x},${arrowBase.y - normal.y}`,
      });
    }
  }

  return (
    <div>
      <div className="rail-scroll overflow-x-auto">
        <div className="min-w-[600px]">
          <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="AI feedback cycle">
            <circle cx={CX} cy={CY} r={67} fill="#090d16" stroke="#2dd4bf" strokeOpacity={0.28} />
            <text x={CX} y={CY - 4} textAnchor="middle" fontSize={13} fontWeight={700} letterSpacing={1.2} fill="#99f6e4">
              FEEDBACK LOOP
            </text>
            <text x={CX} y={CY + 16} textAnchor="middle" fontSize={10} fill="#71717a">
              OUTCOMES → NEXT CYCLE
            </text>
            {conns.map((c, i) => (
              <g key={i}>
                <path d={c.d} fill="none" stroke={c.col} strokeOpacity={0.15} strokeWidth={2.4} strokeLinecap="round" />
                <path
                  d={c.d}
                  fill="none"
                  stroke={c.col}
                  strokeOpacity={c.hot ? 0.95 : 0.5}
                  strokeWidth={c.hot ? 2.4 : 1.7}
                  strokeLinecap="round"
                  className={c.hot ? "pipe-flow-hot" : "pipe-flow"}
                />
                <polygon points={c.arrow} fill={c.col} opacity={c.hot ? 0.95 : 0.55} />
              </g>
            ))}
            {nodes.map((nd, i) => {
              const col = C[nd.tone];
              const p = pos[i];
              const cy = NH / 2;
              return (
                <g
                  key={`${nd.id}-${i}`}
                  transform={`translate(${p.x - NW / 2} ${p.y - NH / 2})`}
                  onClick={() => onNodeClick?.(nd.id)}
                  className="cursor-pointer"
                  style={{ filter: nd.active ? `drop-shadow(0 0 9px ${col})` : undefined }}
                  opacity={nd.dim ? 0.45 : 1}
                >
                  {nd.active && (
                    <rect
                      x={-4}
                      y={-4}
                      width={NW + 8}
                      height={NH + 8}
                      rx={13}
                      fill="none"
                      stroke={col}
                      strokeWidth={1.3}
                      className="pipe-halo"
                    />
                  )}
                  <rect
                    width={NW}
                    height={NH}
                    rx={11}
                    fill={col}
                    fillOpacity={nd.active ? 0.16 : 0.07}
                    stroke={col}
                    strokeOpacity={nd.active ? 1 : 0.5}
                    strokeWidth={nd.active ? 1.6 : 1.1}
                  />
                  <text
                    x={NW / 2}
                    y={nd.sub ? cy - 3 : cy + 4.5}
                    textAnchor="middle"
                    fontSize={16}
                    fontWeight={700}
                    fill={nd.active ? col : "#e4e4e7"}
                  >
                    {nd.label}
                  </text>
                  {nd.sub && (
                    <text x={NW / 2} y={cy + 16} textAnchor="middle" fontSize={12} fill={col} fillOpacity={0.85}>
                      {nd.sub}
                    </text>
                  )}
                  <title>
                    {nd.label}
                    {nd.sub ? ` — ${nd.sub}` : ""}
                  </title>
                </g>
              );
            })}
          </svg>
        </div>
      </div>
      {hint && <p className="mt-1.5 text-[10px] leading-relaxed text-zinc-600">{hint}</p>}
    </div>
  );
}
