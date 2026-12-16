import {writeFileSync} from "node:fs";
import {startFleet, click, advance} from "./click-run.mjs";
import {clickPoints} from "./setup.mjs";

const from = +(process.argv[2] ?? 1), count = +(process.argv[3] ?? 10), out = process.argv[4] ?? null;
const start = +(process.argv[5] ?? 60), gap = +(process.argv[6] ?? 20), clicks = +(process.argv[7] ?? 6);
const spots = clickPoints();
const rows = [];
for (let seed = from; seed < from + count; seed++) {
  const run = startFleet(seed);
  run.runTo(start);
  const series = [];
  for (let k = 0; k < clicks; k++) {
    const spot = spots[(k * 7 + seed) % spots.length];
    const taken = click(run, {...spot, label: spot.label + " (" + (k + 1) + ")"});
    series.push({k: k + 1, clock: +taken.clock.toFixed(1), choice: taken.choice, waiting: taken.waiting, error: taken.error, free: taken.judged?.free ?? null,
      nearestOverall: taken.judged?.nearestOverall ?? null, overallGap: taken.judged?.overallGap ?? null, states: taken.states});
    advance(run, [], gap);
  }
  const stillWaiting = run.logs.filter(e => e.event === "waiting").length;
  rows.push({seed, series, holding: run.fleet.errands.filter(e => e.kind === "click").map(e => ({drone: "D" + (e.index + 1), arrived: e.arrived})), stillWaiting});
  console.log(JSON.stringify({seed, takers: series.map(s => s.choice ?? "none:" + (s.waiting ?? s.error)), free: series.map(s => s.free)}));
}
if (out) writeFileSync(out, JSON.stringify(rows));
