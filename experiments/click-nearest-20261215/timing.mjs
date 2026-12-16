import {writeFileSync} from "node:fs";
import {startFleet, clickPoints, clickTarget} from "./setup.mjs";
import {chooseVehicle} from "../../scripts/dispatch.js";

const from = +(process.argv[2] ?? 1), count = +(process.argv[3] ?? 10), out = process.argv[4] ?? null;
const times = (process.argv[5] ?? "0,60,300").split(",").map(Number);
const spots = clickPoints();
const rows = [];
for (let seed = from; seed < from + count; seed++) {
  for (const time of times) {
    for (const spot of spots) {
      const run = startFleet(seed);
      run.runTo(time);
      const target = clickTarget(spot.x, spot.z, spot.label);
      let chooseMs = null;
      if (target.point) {
        const began = performance.now();
        chooseVehicle(run.fleet.vehicles, {id: "probe", kind: "click", to: target.point, payload: 0, at: run.fleet.clock});
        chooseMs = performance.now() - began;
      }
      const began = performance.now();
      run.fleet.errand(spot.x, spot.z, spot.label);
      const errandMs = performance.now() - began;
      let worstTickMs = 0;
      for (let k = 0; k < 120; k++) {
        const tick = performance.now();
        run.step();
        worstTickMs = Math.max(worstTickMs, performance.now() - tick);
      }
      rows.push({seed, time, kind: spot.kind, label: spot.label, chooseMs, errandMs, worstTickMs});
    }
  }
}
const q = (values, p) => { const s = values.filter(Number.isFinite).sort((a, b) => a - b); return +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(2); };
for (const key of ["chooseMs", "errandMs", "worstTickMs"]) {
  const values = rows.map(r => r[key]);
  console.log(key, "median", q(values, .5), "p90", q(values, .9), "p99", q(values, .99), "max", +Math.max(...values.filter(Number.isFinite)).toFixed(2), "over 16 ms", values.filter(v => v > 16).length + "/" + values.length);
}
if (out) writeFileSync(out, JSON.stringify(rows));
