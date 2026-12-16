import {writeFileSync} from "node:fs";
import {startFleet, click, follow} from "./click-run.mjs";
import {clickPoints} from "./setup.mjs";

const seed = +(process.argv[2] ?? 7), time = +(process.argv[3] ?? 2400), out = process.argv[4] ?? null;
const spots = clickPoints();
const rows = [];
const base = startFleet(seed);
base.runTo(time);
const sinceDelivery = base.booked.filter(e => e.type === "delivered").at(-1)?.at ?? null;
console.log(JSON.stringify({seed, time, held: base.fleet.held, openDeliveries: base.fleet.openDeliveries, errands: base.fleet.errands.map(e => ({drone: "D" + (e.index + 1), kind: e.kind, label: e.label, arrived: e.arrived})),
  charges: base.poses.map((_, i) => Math.round(base.energy.charge(i))), states: base.energy.snapshot(base.poses).drones, lastDeliveryAt: sinceDelivery,
  lastEvents: base.logs.slice(-6).map(e => ({t: +e.t.toFixed(1), event: e.event, message: e.message, command: e.command}))}));
for (const spot of spots) {
  const run = startFleet(seed);
  run.runTo(time);
  const taken = click(run, spot);
  run.fleet.status();
  const statusLine = run.reports.at(-1);
  const outcome = follow(run, taken, {limit: 120});
  const {machines, ...kept} = taken;
  rows.push({...kept, machines, statusLine, outcome});
  console.log(JSON.stringify({label: spot.label, kind: spot.kind, choice: taken.choice, waiting: taken.waiting, error: taken.error, chosenWas: taken.chosenWas, held: run.fleet.held,
    status: statusLine ? statusLine.activity + " | " + statusLine.detail : null, onset: outcome.onset, arrived: outcome.arrived, closest: outcome.closest === null ? null : +outcome.closest.toFixed(1),
    retrying: outcome.retrying, rejected: outcome.rejected, last: outcome.lastReport}));
}
if (out) writeFileSync(out, JSON.stringify(rows));
