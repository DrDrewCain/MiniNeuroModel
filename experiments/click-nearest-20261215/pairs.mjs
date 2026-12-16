import {writeFileSync} from "node:fs";
import {startFleet, click, tracker, advance} from "./click-run.mjs";
import {clickPoints} from "./setup.mjs";

const from = +(process.argv[2] ?? 1), count = +(process.argv[3] ?? 10), out = process.argv[4] ?? null;
const times = (process.argv[5] ?? "0,60,300").split(",").map(Number);
const spots = clickPoints();
const pairs = [[0, 4], [5, 1], [8, 13], [16, 9], [2, 6]].map(([a, b]) => [spots[a], spots[b]]);
const rows = [];
for (let seed = from; seed < from + count; seed++) {
  for (const time of times) {
    for (const [first, second] of pairs) {
      const control = startFleet(seed);
      control.runTo(time);
      const alone = click(control, first), aloneTrack = tracker(control, alone);
      advance(control, [aloneTrack], 240, {until: () => aloneTrack.done});
      const run = startFleet(seed);
      run.runTo(time);
      const a = click(run, first), aTrack = tracker(run, a);
      advance(run, [aTrack], 1);
      const b = click(run, second), bTrack = tracker(run, b);
      const aTaker = a.choice, bMachines = b.machines ?? [];
      const aForB = bMachines.find(m => m.id === aTaker) ?? null, bChosen = bMachines.find(m => m.id === b.choice) ?? null;
      advance(run, [aTrack, bTrack], 240, {until: () => aTrack.done && bTrack.done});
      rows.push({seed, time, first: first.label, second: second.label,
        alone: {choice: alone.choice, outcome: aloneTrack.finish()},
        a: {choice: a.choice, predicted: a.predicted, outcome: aTrack.finish()},
        b: {choice: b.choice, predicted: b.predicted, waiting: b.waiting, error: b.error, judged: b.judged, chosenWas: b.chosenWas, outcome: bTrack.finish(),
          firstTakerStraight: aForB?.straight ?? null, chosenStraight: bChosen?.straight ?? null}});
    }
  }
  console.log("seed", seed, "done");
}
if (out) writeFileSync(out, JSON.stringify(rows));
console.log("rows", rows.length);
