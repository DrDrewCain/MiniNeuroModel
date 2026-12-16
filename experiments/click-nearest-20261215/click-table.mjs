import {writeFileSync} from "node:fs";
import {startFleet, click, follow} from "./click-run.mjs";
import {clickPoints} from "./setup.mjs";

const from = +(process.argv[2] ?? 1), count = +(process.argv[3] ?? 10), out = process.argv[4] ?? null;
const times = (process.argv[5] ?? "0,60,300").split(",").map(Number);
const spots = clickPoints();
const rows = [];
const began = performance.now();
for (let seed = from; seed < from + count; seed++) {
  for (const time of times) {
    for (const spot of spots) {
      const run = startFleet(seed);
      run.runTo(time);
      const taken = click(run, spot);
      const quoted = taken.quote?.seconds ?? 0;
      const outcome = follow(run, taken, {limit: Math.min(400, Math.max(60, quoted * 2 + 40))});
      const {machines, states, ...kept} = taken;
      rows.push({seed, time, ...kept, states, machines, outcome});
    }
  }
  console.log("seed", seed, "done", Math.round((performance.now() - began) / 1000) + " s");
}
if (out) writeFileSync(out, JSON.stringify(rows));
console.log("rows", rows.length);
