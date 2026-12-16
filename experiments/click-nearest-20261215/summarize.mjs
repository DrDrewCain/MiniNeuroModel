import {readFileSync, existsSync} from "node:fs";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";

const metres = units => units / 0.25;
const dir = process.argv[2] ? pathToFileURL(resolve(process.argv[2]) + "/") : new URL("./results/", import.meta.url);
const load = name => existsSync(new URL(name, dir)) ? JSON.parse(readFileSync(new URL(name, dir))) : null;
const quantile = (values, q) => { const s = values.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : null; };
const round = (v, d = 1) => v === null || v === undefined ? null : +v.toFixed(d);
const share = (part, whole) => whole ? round(100 * part / whole) + "% (" + part + "/" + whole + ")" : "0/0";
const tally = list => Object.entries(list.reduce((m, k) => (m[k] = (m[k] ?? 0) + 1, m), {})).sort((a, b) => b[1] - a[1]);

const rows = load("click-table.json");
if (rows) {
  console.log("CLICK TABLE: " + rows.length + " clicks, seeds " + new Set(rows.map(r => r.seed)).size + ", times " + [...new Set(rows.map(r => r.time))].join("/"));
  const problems = rows.filter(r => r.error), waits = rows.filter(r => !r.error && !r.choice), taken = rows.filter(r => r.choice);
  console.log("nothing took the click: " + share(problems.length + waits.length, rows.length));
  console.log("  refused at the point: " + JSON.stringify(tally(problems.map(r => r.kind + ": " + r.error))));
  console.log("  no machine: " + JSON.stringify(tally(waits.map(r => r.waiting ?? "none"))));
  console.log("taken: " + taken.length + "; fleet choice matched the counterfactual chooseVehicle: " + share(taken.filter(r => r.choice === r.predicted).length, taken.length));
  for (const time of [null, ...new Set(rows.map(r => r.time))]) {
    const set = taken.filter(r => time === null || r.time === time);
    const offRoute = set.filter(r => r.judged.shortestRoute && r.choice !== r.judged.shortestRoute);
    const offLine = set.filter(r => r.judged.nearestLine && r.choice !== r.judged.nearestLine);
    const offAny = set.filter(r => r.choice !== r.judged.nearestOverall);
    console.log((time === null ? "ALL" : "t=" + time + " s") + ": not the shortest-route available machine " + share(offRoute.length, set.length) +
      "; not the straight-line nearest available " + share(offLine.length, set.length) + "; not the nearest drone of all " + share(offAny.length, set.length));
    if (offRoute.length) console.log("    shortfall when not shortest: route +" + round(metres(quantile(offRoute.map(r => r.judged.routeGap), .5))) + " m median, +" + round(metres(Math.max(...offRoute.map(r => r.judged.routeGap)))) + " m max; seconds +" +
      round(quantile(offRoute.map(r => r.judged.secondsGap), .5)) + " median, +" + round(Math.max(...offRoute.map(r => r.judged.secondsGap))) + " max; chosen was " + JSON.stringify(tally(offRoute.map(r => r.chosenWas))));
    if (offLine.length) console.log("    straight-line shortfall: +" + round(metres(quantile(offLine.map(r => r.judged.lineGap), .5))) + " m median, +" + round(metres(Math.max(...offLine.map(r => r.judged.lineGap)))) + " m max");
    if (offAny.length) console.log("    nearest drone of all was " + JSON.stringify(tally(offAny.map(r => r.states[Number(r.judged.nearestOverall.slice(1)) - 1]))) + "; extra distance +" + round(metres(quantile(offAny.map(r => r.judged.overallGap), .5))) + " m median");
  }
  const examples = taken.filter(r => r.judged.shortestRoute && r.choice !== r.judged.shortestRoute).slice(0, 6);
  for (const r of examples) {
    const c = r.machines.find(m => m.id === r.choice), s = r.machines.find(m => m.id === r.judged.shortestRoute);
    console.log("  e.g. seed " + r.seed + " t=" + r.time + " " + r.label + ": chose " + c.id + " (" + round(metres(c.length)) + " m, climb " + round(c.climb, 2) + ", energy " + round(c.energy, 2) + ", charge " + round(c.charge, 0) + "%, " + r.chosenWas + ") over " +
      s.id + " (" + round(metres(s.length)) + " m, climb " + round(s.climb, 2) + ", energy " + round(s.energy, 2) + ", charge " + round(s.charge, 0) + "%, " + r.states[Number(s.id.slice(1)) - 1] + ")");
  }
  const outcomes = taken.map(r => r.outcome);
  console.log("follow-through: drone visibly closing (4 m nearer) after median " + quantile(outcomes.map(o => o.onset), .5) + " s, p90 " + quantile(outcomes.map(o => o.onset), .9) + " s, max " + Math.max(...outcomes.map(o => o.onset ?? Infinity)) + " s; never closed " + share(outcomes.filter(o => o.onset === null).length, taken.length));
  const ratio = taken.filter(r => r.outcome.arrived !== null && r.quote?.seconds).map(r => r.outcome.arrived / r.quote.seconds);
  console.log("arrived within the follow window " + share(taken.filter(r => r.outcome.arrived !== null).length, taken.length) + "; arrival / quoted seconds median " + round(quantile(ratio, .5), 2) + ", p90 " + round(quantile(ratio, .9), 2) + ", max " + round(Math.max(...ratio), 2));
  console.log("runs with replanning retries after the click " + share(taken.filter(r => r.outcome.retrying > 0).length, taken.length) + "; handed to another drone mid-way " + share(taken.filter(r => r.outcome.holders.length > 1).length, taken.length) + "; fleet held at end " + share(taken.filter(r => r.outcome.held).length, taken.length));
  const late = taken.filter(r => r.outcome.arrived === null);
  if (late.length) console.log("  not arrived: " + JSON.stringify(late.slice(0, 8).map(r => ({seed: r.seed, t: r.time, label: r.label, choice: r.choice, onset: r.outcome.onset, closest: round(metres(r.outcome.closest ?? NaN)), quote: round(r.quote?.seconds), retry: r.outcome.retrying, last: r.outcome.lastReport}))));
}

const pairs = load("pairs.json");
if (pairs) {
  console.log("\nTWO CLICKS ONE SECOND APART: " + pairs.length + " pairs");
  const aKept = pairs.filter(p => p.a.choice && p.a.outcome.holders.every(h => "D" + (h.index + 1) === p.a.choice));
  console.log("first errand kept by its first drone through the second click: " + share(aKept.length, pairs.filter(p => p.a.choice).length));
  const aArrive = pairs.filter(p => p.a.outcome.arrived !== null && p.alone.outcome.arrived !== null);
  const delays = aArrive.map(p => p.a.outcome.arrived - p.alone.outcome.arrived);
  console.log("first errand arrival vs a single click: median delay " + round(quantile(delays, .5), 2) + " s, max " + round(Math.max(...delays), 2) + " s, " + share(delays.filter(d => d > 2).length, delays.length) + " more than 2 s later; first errand never arrived " + share(pairs.filter(p => p.a.outcome.arrived === null).length, pairs.length));
  const bTaken = pairs.filter(p => p.b.choice);
  console.log("second click taken " + share(bTaken.length, pairs.length) + "; nothing: " + JSON.stringify(tally(pairs.filter(p => !p.b.choice).map(p => p.b.waiting ?? p.b.error))));
  console.log("second taker was the shortest-route available " + share(bTaken.filter(p => p.b.choice === p.b.judged.shortestRoute).length, bTaken.length));
  const firstNearer = bTaken.filter(p => p.b.firstTakerStraight !== null && p.b.firstTakerStraight < p.b.chosenStraight);
  console.log("first click's drone was nearer to the second place than the drone sent " + share(firstNearer.length, bTaken.length) + "; by median " + round(metres(quantile(firstNearer.map(p => p.b.chosenStraight - p.b.firstTakerStraight), .5))) + " m");
  console.log("second errand onset median " + quantile(bTaken.map(p => p.b.outcome.onset), .5) + " s, p90 " + quantile(bTaken.map(p => p.b.outcome.onset), .9) + " s; arrived " + share(bTaken.filter(p => p.b.outcome.arrived !== null).length, bTaken.length));
}

const sequence = load("sequence.json");
if (sequence) {
  console.log("\nREPEATED CLICKS (20 s apart from 60 s): " + sequence.length + " seeds");
  const byK = new Map();
  for (const row of sequence) for (const s of row.series) { if (!byK.has(s.k)) byK.set(s.k, []); byK.get(s.k).push(s); }
  for (const [k, list] of byK) console.log("  click " + k + ": taken " + share(list.filter(s => s.choice).length, list.length) + ", free machines median " + quantile(list.map(s => s.free), .5) + ", earlier-click drones still holding station " + quantile(list.map(s => s.states.filter(x => x.includes("clicked")).length), .5) + "; nothing: " + JSON.stringify(tally(list.filter(s => !s.choice).map(s => s.waiting ?? s.error))));
}

const stall = load("stall-seed7.json");
if (stall) {
  console.log("\nCLICK ON SEED 7 AT 2400 S: " + stall.length + " clicks, each on its own replay");
  console.log("taken " + share(stall.filter(row => row.choice).length, stall.length) + "; fleet held at the click " + share(stall.filter(row => row.outcome.held).length, stall.length));
  const taken = stall.filter(row => row.choice);
  console.log("of those taken: drone visibly closing within 120 s " + share(taken.filter(row => row.outcome.onset !== null).length, taken.length) + "; arrived within 120 s " + share(taken.filter(row => row.outcome.arrived !== null).length, taken.length));
  console.log("status said 'Flying to …' while nothing moved " + share(stall.filter(row => row.choice && row.outcome.onset === null && /^Flying to/.test(row.outcome.lastReport ?? "")).length, stall.length));
}
