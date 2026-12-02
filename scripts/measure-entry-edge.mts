// scripts/measure-entry-edge.mts - Buoc 1: do 4 tin hieu A/B/C/D, walk-forward 60/40, chi do khong vao lenh
import { fetchKlinesDirect } from "../src/lib/klines-direct";
import { computeRegime } from "../src/lib/autopsy";
const FEE = 0.0004, SLIP = 0.0007;
const SYMBOLS = ["BTCUSDT","ETHUSDT","LINKUSDT","PENDLEUSDT","ARBUSDT"];
const TFS = ["1m","5m","15m","30m","1h","4h","1d"] as const;
const TF_CFG: Record<string, {tp:number; sl:number; hold:number}> = {
  "1m": {tp:0.005, sl:0.0025, hold:40},
  "5m": {tp:0.008, sl:0.004, hold:30},
  "15m": {tp:0.012, sl:0.006, hold:24},
  "30m": {tp:0.018, sl:0.009, hold:20},
  "1h": {tp:0.025, sl:0.0125, hold:16},
  "4h": {tp:0.04, sl:0.02, hold:12},
  "1d": {tp:0.06, sl:0.03, hold:10},
};
async function measureOne(sym: string, tf: string) {
  const {tp: TP, sl: SL, hold: HOLD} = TF_CFG[tf] || {tp:0.03, sl:0.015, hold:40};
  const kl: any[] = await fetchKlinesDirect(sym, tf, 2000);
  const btcKl: any[] = await fetchKlinesDirect("BTCUSDT", tf, 2000);
  const tfKls: Record<string, any[]> = {};
  for (const t of TFS) if (t !== tf) { try { tfKls[t] = await fetchKlinesDirect(sym, t, 200); } catch { tfKls[t] = []; } }
  const rows: any[] = [];
  for (let i = 20; i < kl.length - HOLD; i++) {
    const btcReg = computeRegime(btcKl.slice(0, i + 1));
    const prevClose = kl[i-1].c, curClose = kl[i].c;
    const confirmLong = curClose > prevClose, confirmShort = curClose < prevClose;
    const window = kl.slice(i-20, i);
    const low20 = Math.min(...window.map((k:any)=>k.l));
    const high20 = Math.max(...window.map((k:any)=>k.h));
    const nearLow = (curClose - low20)/curClose < 0.005;
    const nearHigh = (high20 - curClose)/curClose < 0.005;
    let agree = 0;
    for (const tt of TFS) {
      let k: any[] = [];
      if (tt === tf) k = kl.slice(0, i+1);
      else {
        const arr = tfKls[tt] || [];
        // lay index moi nhat co t <= kl[i].t
        let idx = -1;
        for (let j=0;j<arr.length;j++) if (arr[j].t <= kl[i].t) idx=j; else break;
        if (idx < 20) continue;
        k = arr.slice(0, idx+1);
      }
      if (!k || k.length < 20) continue;
      const r = computeRegime(k);
      if (r === "trend_down" && curClose < prevClose) agree++;
      if (r !== "trend_down" && curClose > prevClose) agree++;
    }
    const btcOk = (dir:number) => dir===-1 ? btcReg==="trend_down" : btcReg!=="trend_down";
    const altReg = computeRegime(kl.slice(0, i+1));
    const altOk = (dir:number) => dir===-1 ? altReg!=="trend_up" : altReg!=="trend_down";
    const signals: Record<string, number> = {
      A: btcReg==="trend_down" ? -1 : 1,
      B: btcOk(-1) && confirmShort ? -1 : btcOk(1) && confirmLong ? 1 : 0,
      C: btcOk(-1) && confirmShort && nearHigh ? -1 : btcOk(1) && confirmLong && nearLow ? 1 : 0,
      D: agree===7 ? (curClose>prevClose?1:-1) : 0,
      D5: agree>=5 ? (curClose>prevClose?1:-1) : 0,
      D6: agree>=6 ? (curClose>prevClose?1:-1) : 0,
      E: confirmShort && nearHigh ? -1 : confirmLong && nearLow ? 1 : 0,
      F: altOk(-1) && confirmShort && nearHigh ? -1 : altOk(1) && confirmLong && nearLow ? 1 : 0,
    };
    for (const [name, dir] of Object.entries(signals)) {
      if (dir===0) continue;
      const entry = curClose;
      const fut = kl.slice(i+1, i+1+HOLD);
      let pnl=0, fav=false;
      if (dir===1) {
        fav = fut[0].c > entry;
        const hitTp = fut.findIndex((k:any)=>k.h>=entry*(1+TP));
        const hitSl = fut.findIndex((k:any)=>k.l<=entry*(1-SL));
        if (hitTp>=0 && (hitSl<0 || hitTp<hitSl)) pnl=TP;
        else if (hitSl>=0) pnl=-SL;
        else pnl=(fut[fut.length-1].c-entry)/entry;
      } else {
        fav = fut[0].c < entry;
        const hitTp = fut.findIndex((k:any)=>k.l<=entry*(1-TP));
        const hitSl = fut.findIndex((k:any)=>k.h>=entry*(1+SL));
        if (hitTp>=0 && (hitSl<0 || hitTp<hitSl)) pnl=TP;
        else if (hitSl>=0) pnl=-SL;
        else pnl=(entry-fut[fut.length-1].c)/entry;
      }
      rows.push({sig:name, idx:i, pnlNet:pnl-2*(FEE+SLIP), win:pnl>0, fav});
    }
  }
  const split = Math.floor(kl.length*0.6);
  for (const sig of ["A","B","C","D","D5","D6","E","F"]) {
    for (const [label, filt] of [["60% dau",(r:any)=>r.idx<split],["40% sau",(r:any)=>r.idx>=split]] as const) {
      const sub = rows.filter(r=>r.sig===sig && filt(r));
      if (!sub.length) { console.log(`${sym} ${tf} ${sig} ${label}: 0 trade`); continue; }
      const wr = sub.filter((r:any)=>r.win).length/sub.length*100;
      const exp = sub.reduce((a:any,r:any)=>a+r.pnlNet,0)/sub.length*100;
      const fav = sub.filter((r:any)=>r.fav).length/sub.length*100;
      console.log(`${sym} ${tf} ${sig} ${label}: n=${sub.length} WR=${wr.toFixed(1)}% ExpNet=${exp.toFixed(2)}% favImm=${fav.toFixed(1)}% ${"BO"}`);
    }
  }
}
for (const sym of SYMBOLS) for (const tf of TFS) await measureOne(sym, tf);
