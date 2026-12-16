import {readFileSync} from "node:fs";

const folder = new URL(process.argv[2] ?? "./results/quote-time-bbc82d1/", import.meta.url);
const rows = JSON.parse(readFileSync(new URL("clicks.json", folder))).filter(row => row.sent && row.actual !== null);
const q = (values, p) => { const s = values.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(2) : null; };
const spread = values => "p10 " + q(values, .1) + " median " + q(values, .5) + " p90 " + q(values, .9);
const descent = row => Math.max(0, (row.climbQuoted ?? 0) - row.rise);
const level = row => (row.climbQuoted ?? 0) < .5 && descent(row) < .5 && row.overTop < .5;
const within = values => values.filter(v => v >= .75 && v <= 1.25).length + "/" + values.length;

console.log("clicks that arrived", rows.length);
const flat = rows.filter(level);
console.log("\nlevel flights (no climb, no descent on the route, no lane above it): n", flat.length);
console.log("  actual / quoted", spread(flat.map(r => r.actual / r.quoted)), "| within a quarter", within(flat.map(r => r.actual / r.quoted)));
console.log("  actual - route/5 (s)", spread(flat.map(r => r.actual - r.route / 5)));
console.log("  flown / route", spread(flat.map(r => r.flown / r.route)));

const down = rows.filter(r => (r.climbQuoted ?? 0) < .5 && descent(r) >= 2 && r.overTop < .5);
console.log("\ndescent only (route goes down at least 2 units, no lane above it): n", down.length);
console.log("  actual / quoted", spread(down.map(r => r.actual / r.quoted)));
console.log("  descent on the route (units)", spread(down.map(descent)));
console.log("  (actual - quoted) / descent: seconds per unit of descent", spread(down.map(r => (r.actual - r.quoted) / descent(r))));
console.log("  actual / (quoted + descent/3)", spread(down.map(r => r.actual / (r.quoted + descent(r) / 3))), "| within a quarter", within(down.map(r => r.actual / (r.quoted + descent(r) / 3))));

const lane = rows.filter(r => r.overTop >= 2);
console.log("\nlane above the route by at least 2 units: n", lane.length, "of", rows.length);
console.log("  lane height above the route top (units)", spread(lane.map(r => r.overTop)));
console.log("  actual / quoted", spread(lane.map(r => r.actual / r.quoted)));
const rest = r => r.actual - r.quoted - descent(r) / 3;
console.log("  (actual - quoted - descent/3) / lane height: seconds per unit of lane", spread(lane.map(r => rest(r) / r.overTop)));
console.log("  actual / (quoted + descent/3 + 2 * lane/3)", spread(lane.map(r => r.actual / (r.quoted + descent(r) / 3 + 2 * r.overTop / 3))), "| within a quarter", within(lane.map(r => r.actual / (r.quoted + descent(r) / 3 + 2 * r.overTop / 3))));

const all = r => r.quoted + descent(r) / 3 + 2 * r.overTop / 3;
console.log("\nall clicks");
console.log("  actual / quoted", spread(rows.map(r => r.actual / r.quoted)), "| within a quarter", within(rows.map(r => r.actual / r.quoted)));
console.log("  actual / (quoted + descent/3)", spread(rows.map(r => r.actual / (r.quoted + descent(r) / 3))), "| within a quarter", within(rows.map(r => r.actual / (r.quoted + descent(r) / 3))));
console.log("  actual / (quoted + descent/3 + 2 * lane/3)", spread(rows.map(r => r.actual / all(r))), "| within a quarter", within(rows.map(r => r.actual / all(r))));
console.log("  share with descent on the route", rows.filter(r => descent(r) >= .5).length + "/" + rows.length, "| share with a lane above the route", rows.filter(r => r.overTop >= .5).length + "/" + rows.length);

const upToTop = r => r.overTop + Math.max(0, r.rise), downFromTop = r => r.overTop + Math.max(0, -r.rise);
const flight = r => .68 + Math.max(r.route / 5, upToTop(r) / 3) + downFromTop(r) / 3;
console.log("\nthe track as flyTrack flies it: climb to the top of the flight while the horizontal leg runs, then come straight down onto the spot");
console.log("  seconds = 0.68 + max(route/5, climb to top/3) + (top - spot)/3, with the top as flown");
console.log("  actual / that", spread(rows.map(r => r.actual / flight(r))), "| within a quarter", within(rows.map(r => r.actual / flight(r))));
console.log("  same on clicks with no replan", spread(rows.filter(r => r.replans === 0).map(r => r.actual / flight(r))), "| within a quarter", within(rows.filter(r => r.replans === 0).map(r => r.actual / flight(r))));
console.log("  descent from the top to the spot (units)", spread(rows.map(downFromTop)), "| as seconds at 3 units/s", spread(rows.map(r => downFromTop(r) / 3)));
console.log("  quoted seconds", spread(rows.map(r => r.quoted)), "| actual seconds", spread(rows.map(r => r.actual)));
