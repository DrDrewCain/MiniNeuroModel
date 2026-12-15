import {writeFileSync} from "node:fs";
import {site, space, at, nameOf} from "./setup.mjs";
import {placeChargers, createEnergy} from "../../scripts/energy.js";
import {createOrderStream} from "../../scripts/delivery.js";
import {formation, createFleet, destination} from "../../scripts/flight.js";
import * as LW from "../../scripts/living_world.js";

const first = +(process.argv[2] ?? 1), seeds = +(process.argv[3] ?? 8), perSeed = +(process.argv[4] ?? 30), out = process.argv[5] ?? null, besidePins = process.argv[6] === "stands";
const dt = 1 / 60, [x0, x1, z0, z1] = site.extent;

function startRun(seed) {
  const poses = formation(space, space.home, 6).map(p => ({...p, yaw: 0}));
  const energy = createEnergy(space, 6), logs = [], books = [];
  const fleet = createFleet(space, poses, row => logs.push({t: fleet.clock, ...row}), () => {}, {energy, ledger: {record: event => books.push({t: fleet.clock, ...event})}});
  const stream = createOrderStream(site, {seed});
  const blank = new Uint8Array(160 * 96 * 4);
  fleet.send("survey");
  function step() {
    fleet.tick(dt);
    const order = stream.next(fleet.clock, fleet.openDeliveries);
    if (order) fleet.deliver(order);
    if (fleet.scanning) fleet.observe(blank, 160, 96);
  }
  return {fleet, poses, logs, books, step};
}

function pickSpot(random, poses) {
  for (;;) {
    const near = poses[Math.floor(random() * poses.length)], reach = 5 * 30 ** random(), turn = random() * 2 * Math.PI;
    const x = near.x + reach * Math.cos(turn), z = near.z + reach * Math.sin(turn);
    if (x < x0 + 4 || x > x1 - 4 || z < z0 + 4 || z > z1 - 4) continue;
    const here = at(x, z), kind = here.kind === "building" || here.kind === "part" ? "roof" : ["street", "plaza", "bridge", "pier"].includes(here.kind) ? "street" : here.kind;
    if (kind === "water") continue;
    try { destination(space, x, z, "probe"); } catch { continue; }
    return {x, z, kind, label: nameOf(x, z).name};
  }
}

function besidePin(run, random) {
  const pins = run.fleet.errands.filter(errand => !errand.arrived);
  if (!pins.length) return null;
  const pin = pins[Math.floor(random() * pins.length)], turn = random() * 2 * Math.PI, x = pin.point.x + 0.5 * Math.cos(turn), z = pin.point.z + 0.5 * Math.sin(turn);
  try { destination(space, x, z, "probe"); } catch { return null; }
  const here = at(x, z);
  return {x, z, kind: here.kind === "building" || here.kind === "part" ? "roof" : "street", label: nameOf(x, z).name};
}

const speedOf = v => Math.hypot(v.x, v.y, v.z);
const rows = [];
for (let seed = first; seed < first + seeds; seed++) {
  const run = startRun(seed), random = LW.rng(LW.hash(seed, "quote-clicks"));
  const warm = 10 + random() * 50;
  while (run.fleet.clock < warm) run.step();
  for (let n = 0; n < perSeed; n++) {
    let spot = besidePins ? besidePin(run, random) : pickSpot(random, run.poses);
    for (let wait = 0; !spot && wait < 120; wait++) { for (let k = 0; k < 60; k++) run.step(); spot = besidePin(run, random); }
    if (!spot) break;
    const mark = run.logs.length, clickedAt = run.fleet.clock;
    const answer = run.fleet.errand(spot.x, spot.z, spot.label);
    const added = run.logs.slice(mark);
    const id = added.find(row => row.event === "command" && row.id)?.id ?? null;
    const dispatch = added.find(row => row.event === "dispatch" && row.id === id) ?? null;
    if (!dispatch) {
      rows.push({seed, n, clickedAt, kind: spot.kind, sent: false, waiting: added.some(row => row.event === "waiting"), answer});
      for (let k = 0; k < 600; k++) run.step();
      continue;
    }
    const index = dispatch.drone - 1, start = {...run.poses[index]}, velocity = run.fleet.velocities[index];
    const hovering = speedOf(velocity) < 0.2;
    const fleetMoving = run.fleet.velocities.filter(v => speedOf(v) >= 0.2).length;
    let movedAt = null, flown = 0, top = start.y, last = {...start}, ascent = 0, descent = 0, arrivedAt = null, lost = null;
    let replans = 0, plan = run.fleet.adaptation;
    let booked = run.books.length;
    for (let k = 0; k < 240 * 60 && arrivedAt === null && lost === null; k++) {
      run.step();
      const p = run.poses[index];
      const leg = Math.hypot(p.x - last.x, p.y - last.y, p.z - last.z);
      flown += leg;
      ascent += Math.max(0, p.y - last.y);
      descent += Math.max(0, last.y - p.y);
      top = Math.max(top, p.y);
      last = {...p};
      if (run.fleet.adaptation !== plan) { replans += plan !== null ? 1 : 0; plan = run.fleet.adaptation; }
      if (movedAt === null && Math.hypot(p.x - start.x, p.y - start.y, p.z - start.z) > 0.25) movedAt = run.fleet.clock;
      const fresh = run.books.slice(booked);
      booked = run.books.length;
      const arrived = fresh.find(event => event.type === "arrived" && event.id === id);
      if (arrived) arrivedAt = arrived.t;
      const closed = fresh.find(event => (event.type === "cancelled" || event.type === "failed") && event.id === id);
      if (closed) lost = closed.reason ?? closed.type;
      if (!run.fleet.errands.some(errand => errand.id === id) && arrivedAt === null && !closed) lost = "dropped";
    }
    const quoted = dispatch.bid.seconds, actual = arrivedAt === null ? null : arrivedAt - dispatch.t;
    const from = dispatch.from, to = dispatch.to;
    rows.push({seed, n, clickedAt, kind: spot.kind, sent: true, answer, drone: dispatch.drone, quoted, actual, ratio: actual === null ? null : actual / quoted,
      route: dispatch.route, climbQuoted: dispatch.bid.climb ?? null, straight: Math.hypot(to[0] - from[0], to[2] - from[2]), rise: to[1] - from[1],
      stand: Boolean(dispatch.requested), hovering, fleetMoving, startDelay: movedAt === null ? null : movedAt - dispatch.t,
      flown, ascent, descent, overTop: top - Math.max(from[1], to[1]), replans, lost});
    const settle = 2 + random() * 30;
    for (let k = 0; k < settle * 60; k++) run.step();
  }
  console.error("seed", seed, "done at", run.fleet.clock.toFixed(0), "s");
}
if (out) writeFileSync(out, JSON.stringify(rows));
const done = rows.filter(row => row.sent && row.actual !== null);
const q = (values, p) => { const s = values.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(2) : null; };
const line = (name, set) => console.log(name.padEnd(34), "n", String(set.length).padStart(3), "| ratio actual/quoted p10", q(set.map(r => r.ratio), .1), "median", q(set.map(r => r.ratio), .5), "p90", q(set.map(r => r.ratio), .9),
  "| quoted median", q(set.map(r => r.quoted), .5), "s actual median", q(set.map(r => r.actual), .5), "s | start delay median", q(set.map(r => r.startDelay), .5), "s");
console.log("clicks", rows.length, "sent", rows.filter(r => r.sent).length, "arrived", done.length, "lost", rows.filter(r => r.sent && r.lost).map(r => r.lost).join(", ") || "none");
line("all", done);
line("had to climb (quoted climb > 0.5)", done.filter(r => r.climbQuoted > 0.5));
line("no climb in the quote", done.filter(r => !(r.climbQuoted > 0.5)));
line("at a stand", done.filter(r => r.stand));
line("not at a stand", done.filter(r => !r.stand));
line("hovering at dispatch", done.filter(r => r.hovering));
line("moving at dispatch (survey leg)", done.filter(r => !r.hovering));
line("whole fleet hovering", done.filter(r => r.fleetMoving === 0));
line("quoted under 5 s", done.filter(r => r.quoted < 5));
line("quoted 5 to 10 s", done.filter(r => r.quoted >= 5 && r.quoted < 10));
line("quoted 10 to 20 s", done.filter(r => r.quoted >= 10 && r.quoted < 20));
line("quoted 20 s or more", done.filter(r => r.quoted >= 20));
line("no replan during the flight", done.filter(r => r.replans === 0));
line("replanned during the flight", done.filter(r => r.replans > 0));
console.log("within a quarter of the quote:", done.filter(r => r.ratio >= .75 && r.ratio <= 1.25).length + "/" + done.length);
