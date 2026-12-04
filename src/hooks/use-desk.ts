"use client";

import { useEffect, useRef, useState } from "react";
import { DeskEngine, TICK_MS, type DeskSnapshot } from "@/lib/desk/engine";

/**
 * Runs the desk simulation client-side. Returns null until mounted
 * (the page renders a boot screen first to avoid hydration mismatches).
 */
export function useDesk(): DeskSnapshot | null {
  const engineRef = useRef<DeskEngine | null>(null);
  const [snap, setSnap] = useState<DeskSnapshot | null>(null);

  useEffect(() => {
    const engine = new DeskEngine();
    engine.seed();
    engineRef.current = engine;
    const id = setInterval(() => setSnap(engine.tick()), TICK_MS);
    // first paint right away, but outside the effect body (async)
    const t0 = setTimeout(() => setSnap(engine.tick()), 0);
    return () => {
      clearInterval(id);
      clearTimeout(t0);
    };
  }, []);

  return snap;
}
