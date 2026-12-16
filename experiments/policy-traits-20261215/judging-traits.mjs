const sim = await import("../../scripts/policy_sim.js");
const TRAIN = sim.seeds(1, 20), JUDGE = sim.seeds(9101, 30);
const K = {drone: {speed: 18, perMetre: 0.011, perClimb: 0.01, windSlow: 0.04, windEnergy: 0.03, climbSeconds: 0}, rover: {speed: 3, perMetre: 0.005, perClimb: 0.08, windSlow: 0, windEnergy: 0, climbSeconds: 3}};
const fleet = sim.policiesFor(0);
for (const seed of TRAIN) sim.simulate({seed, policies: fleet, learn: true});
const trips = {}, record = [];
const wrapped = Object.fromEntries(Object.entries(fleet).map(([id, p]) => [id, {score: p.score, learn: p.learn, predictEnergy: f => { (trips[id] ??= []).push({f, energy: p.predictEnergy(f), seconds: p.predictSeconds(f)}); return p.predictEnergy(f); }}]));
const changed = [];
for (const seed of JUDGE) changed.push(sim.simulate({seed, policies: wrapped, learn: false, record}).changedShare);
const geo = values => Math.exp(values.reduce((a, b) => a + Math.log(b), 0) / values.length);
const middle = values => [...values].sort((a, b) => a - b)[values.length >> 1];
console.log("trait readout at each vehicle's own judged trips (geometric means of ratio to rated):");
const factors = {drone: [], rover: []};
for (const {id, kind} of sim.FLEET) {
  const t = sim.TRAITS[id], k = K[kind], list = trips[id];
  const trueEnergy = ({f}) => (f.length * k.perMetre * t.perDistance + f.climb * k.perClimb * t.perClimb) * (1 + k.windEnergy * t.wind * f.wind) / t.health / f.energy;
  const trueTime = ({f}) => (f.length / (k.speed * t.speed) * (1 + k.windSlow * t.wind * f.wind) + k.climbSeconds * f.climb) / f.seconds;
  const m = fleet[id].machine();
  factors[kind].push(geo(list.map(trueEnergy)));
  console.log(" ", id, kind.padEnd(5), "trips", String(list.length).padStart(4), "median wind", middle(list.map(x => x.f.wind)).toFixed(1), "min wind", Math.min(...list.map(x => x.f.wind)).toFixed(1), "median climb", middle(list.map(x => x.f.climb)).toFixed(0),
    "| energy true", geo(list.map(trueEnergy)).toFixed(3), "learned", geo(list.map(x => x.energy / x.f.energy)).toFixed(3),
    "| time true", geo(list.map(trueTime)).toFixed(3), "learned", geo(list.map(x => x.seconds / x.f.seconds)).toFixed(3),
    "| intercept energy", Math.exp(m.energy[0]).toFixed(2), "wind slope", m.energy[1].toFixed(3), "intercept time", Math.exp(m.seconds[0]).toFixed(2), "wind slope", m.seconds[1].toFixed(3),
    "| traits health", t.health.toFixed(2), "perDistance", t.perDistance.toFixed(2), "perClimb", t.perClimb.toFixed(2), "wind", t.wind.toFixed(2), "speed", t.speed.toFixed(2));
}
const delivered = record.length, meanEnergy = record.reduce((a, r) => a + r.real, 0) / delivered;
const spreadOf = list => Math.max(...list) / Math.min(...list) - 1;
const share = sim.spread(changed).mean;
console.log("headroom: mean real energy per delivery", meanEnergy.toFixed(2), "· energy factor spread drones", spreadOf(factors.drone).toFixed(3), "rovers", spreadOf(factors.rover).toFixed(3), "· changed share", share.toFixed(3));
console.log("  upper bound on reward gain from energy = 0.02 × energy × spread × changed share =", (0.02 * meanEnergy * Math.max(spreadOf(factors.drone), spreadOf(factors.rover)) * share).toFixed(5), "against an SE of 0.0016");
