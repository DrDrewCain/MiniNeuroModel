import {startFleet, clickTarget, offers} from "./setup.mjs";

const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

export function doing(run, index) {
  const job = run.fleet.errands.find(errand => errand.index === index);
  const energyState = run.energy.snapshot(run.poses).drones[index];
  if (job?.kind === "deliver") return "delivering";
  if (job) return job.arrived ? "holding a clicked place" : "flying to a clicked place";
  if (energyState !== "working") return energyState;
  return "surveying";
}

export function judge(before, choice) {
  const free = before.machines.filter(m => !m.busy);
  const able = free.filter(m => Number.isFinite(m.value));
  const byRoute = able.reduce((best, m) => !best || m.length < best.length ? m : best, null);
  const byLine = able.reduce((best, m) => !best || m.straight < best.straight ? m : best, null);
  const byLineAny = before.machines.reduce((best, m) => !best || m.straight < best.straight ? m : best, null);
  const chosen = before.machines.find(m => m.id === choice) ?? null;
  return {
    free: free.length, able: able.length,
    shortestRoute: byRoute?.id ?? null, nearestLine: byLine?.id ?? null, nearestOverall: byLineAny?.id ?? null,
    chosenLength: chosen?.length ?? null, chosenSeconds: chosen?.seconds ?? null, chosenStraight: chosen?.straight ?? null,
    routeGap: chosen && byRoute ? chosen.length - byRoute.length : null,
    secondsGap: chosen && byRoute ? chosen.seconds - byRoute.seconds : null,
    lineGap: chosen && byLine ? chosen.straight - byLine.straight : null,
    overallGap: chosen && byLineAny ? chosen.straight - byLineAny.straight : null
  };
}

export function click(run, spot) {
  const target = clickTarget(spot.x, spot.z, spot.label);
  const mark = run.logs.length, clock = run.fleet.clock;
  const before = target.point ? offers(run.fleet, target.point) : null;
  const states = run.poses.map((_, i) => doing(run, i));
  const error = run.fleet.errand(spot.x, spot.z, spot.label);
  const fresh = run.logs.slice(mark);
  const dispatch = fresh.find(e => e.event === "dispatch" && e.command === spot.label);
  const waiting = fresh.find(e => e.event === "waiting" && e.command === spot.label);
  const choice = dispatch?.vehicle ?? null;
  return {
    clock, label: spot.label, kind: spot.kind, point: target.point ?? null, error: error ?? null, problem: target.problem ?? null,
    choice, predicted: before?.choice ?? null, waiting: waiting?.message ?? null, recalled: dispatch?.recalled ?? null,
    chosenWas: choice ? states[Number(choice.slice(1)) - 1] : null, states,
    quote: dispatch ? {length: dispatch.route, seconds: dispatch.bid?.seconds ?? null} : null,
    judged: before ? judge(before, choice) : null, machines: before?.machines ?? null
  };
}

export function tracker(run, taken) {
  const start = run.fleet.clock, mark = run.logs.length, reportMark = run.reports.length, holders = [];
  const result = {onset: null, arrived: null, retrying: 0, rejected: 0, held: false, holders, closest: null, lastReport: null, firstReport: null};
  const holderOf = () => run.fleet.errands.find(e => e.kind === "click" && e.label === taken.label && e.point.x === taken.point.x && e.point.z === taken.point.z);
  let initial = null;
  function update() {
    if (!taken.point || result.arrived !== null) return;
    const job = holderOf();
    if (!job) return;
    if (holders.at(-1)?.index !== job.index) { holders.push({index: job.index, at: +(run.fleet.clock - start).toFixed(2)}); initial = flat(run.poses[job.index], taken.point); }
    const gap = flat(run.poses[job.index], taken.point);
    result.closest = result.closest === null ? gap : Math.min(result.closest, gap);
    if (result.onset === null && gap < initial - 1) result.onset = +(run.fleet.clock - start).toFixed(2);
    if (job.arrived) result.arrived = +(run.fleet.clock - start).toFixed(2);
  }
  function finish() {
    const later = run.logs.slice(mark);
    result.retrying = later.filter(e => e.event === "retrying").length;
    result.rejected = later.filter(e => e.event === "rejected").length;
    result.held = run.fleet.held;
    const reports = run.reports.slice(reportMark);
    result.firstReport = reports[0] ? reports[0].activity + " | " + reports[0].detail : null;
    result.lastReport = reports.at(-1) ? reports.at(-1).activity + " | " + reports.at(-1).detail : null;
    return result;
  }
  return {update, finish, get done() { return !taken.point || result.arrived !== null; }};
}

export function advance(run, trackers, seconds, {until = () => false} = {}) {
  const start = run.fleet.clock;
  let steps = 0;
  run.fleet.status();
  while (run.fleet.clock - start < seconds - 1e-9) {
    run.step();
    if (++steps % 30 === 0) run.fleet.status();
    for (const t of trackers) t.update();
    if (until()) break;
  }
}

export function follow(run, taken, {limit = 240} = {}) {
  const t = tracker(run, taken);
  advance(run, [t], limit, {until: () => t.done});
  return t.finish();
}

export {startFleet};
