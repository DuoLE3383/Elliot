import { db } from "../src/lib/db";
async function main() {
  const base = process.env.ELLIOT_URL || "http://localhost:3000"\;
  console.log("[retrain] POST /api/engine train-all with NEW logic (triple-barrier + MFE/MAE + freeze difficulty)");
  const res = await fetch(base + "/api/engine", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "train" }) });
  const txt = await res.text();
  console.log("[retrain] train-all queued:", res.status, txt.slice(0, 300));
  if (!res.ok) { console.log("Train-all failed to queue, stop"); await db.$disconnect(); return; }
  // Poll engine snapshot for train job progress
  for (let k = 0; k < 60; k++) {
    await new Promise((r) => setTimeout(r, 10000));
    try {
      const s = await fetch(base + "/api/engine");
      const j: any = await s.json();
      const jobs = j.jobs || j.lanes || j;
      console.log("[retrain] poll " + (k+1) + "/60 jobs=" + JSON.stringify(jobs).slice(0, 400));
      const s2 = JSON.stringify(jobs).toLowerCase();
      if (!s2.includes("train") || s2.includes('"train":null') || s2.includes("idle")) { console.log("[retrain] train job seems idle, check audit below"); break; }
    } catch (e: any) { console.log("[retrain] poll error " + e?.message); }
  }
  console.log("===== AUDIT latest finetuneRun (new logic) =====");
  const latest = await db.finetuneRun.findMany({ orderBy: { createdAt: "desc" }, take: 15 });
  for (const r of latest) console.log(r.symbol + " " + r.interval + " kind=" + r.kind + " auc=" + r.auc + " acc=" + r.acc + " samples=" + r.samples + " " + r.createdAt.toISOString());
  const total = await db.finetuneRun.count();
  console.log("[retrain] total finetuneRun rows=" + total);
  await db.$disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });
