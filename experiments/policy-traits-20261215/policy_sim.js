import {createPolicy} from "./policy.js";
import {orderReward} from "../../scripts/ledger.js";
import {bidWeights} from "./dispatch.js";

export const SIM = Object.freeze({size: 1000, hours: 8, step: 2, every: 60, expire: 900, reserve: 20, recharge: 0.6, chargeBelow: 50, heavyShare: 0.15, dueFrom: 120, dueSpan: 240, stranded: 5});

export const TRAIT_SEED = 9001;

export const FLEET = Object.freeze([
  {id: "D1", kind: "drone", base: [200, 500]}, {id: "D2", kind: "drone", base: [800, 500]},
  {id: "D3", kind: "drone", base: [500, 200]}, {id: "D4", kind: "drone", base: [500, 800]},
  {id: "R1", kind: "rover", base: [250, 250]}, {id: "R2", kind: "rover", base: [750, 250]}, {id: "R3", kind: "rover", base: [500, 880]}
]);

const KINDS = Object.freeze({
  drone: {speed: 18, payload: 2.5, perMetre: 0.011, perClimb: 0.01, windSlow: 0.04, windEnergy: 0.03, climbSeconds: 0, windRisk: 0.00015, climbRisk: 0},
  rover: {speed: 3, payload: 20, perMetre: 0.005, perClimb: 0.08, windSlow: 0, windEnergy: 0, climbSeconds: 3, windRisk: 0, climbRisk: 0.000005}
});

export function generator(seed) {
  let t = seed >>> 0;
  return () => { t = (t + 0x6D2B79F5) >>> 0; let r = Math.imul(t ^ t >>> 15, 1 | t); r ^= r + Math.imul(r ^ r >>> 7, 61 | r); return ((r ^ r >>> 14) >>> 0) / 4294967296; };
}

const mix = (...parts) => parts.reduce((h, part) => Math.imul(h ^ (typeof part === "number" ? part : [...String(part)].reduce((a, c) => Math.imul(a ^ c.codePointAt(0), 16777619), 2166136261)), 2654435761) >>> 0, 0x9E3779B9);
const smooth = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const between = (random, low, high) => low + (high - low) * random();
const gauss = random => Math.sqrt(-2 * Math.log(Math.max(random(), 1e-12))) * Math.cos(2 * Math.PI * random());

export const windAt = ([x]) => 9 * smooth(0, SIM.size, x);
export const heightAt = ([, z]) => 60 * smooth(SIM.size / 3, SIM.size, z);

export function traitsFor(seed) {
  return Object.fromEntries(FLEET.map(({id, kind}) => {
    const random = generator(mix(seed, "traits", id));
    const health = between(random, 0.75, 1), perDistance = between(random, 0.85, 1.15), perClimb = between(random, 0.85, 1.15);
    const wind = kind === "drone" ? between(random, 0.8, 1.5) : 1, speed = kind === "rover" ? between(random, 0.9, 1.1) : 1;
    return [id, {health, perDistance, perClimb, wind, speed}];
  }));
}

export const TRAITS = Object.freeze(traitsFor(TRAIT_SEED));
const NOMINAL = Object.freeze({health: 1, perDistance: 1, perClimb: 1, wind: 1, speed: 1});

function ordersFor(seed) {
  const random = generator(mix(seed, "orders")), orders = [];
  for (let at = 0, n = 0; at < SIM.hours * 3600; at += SIM.every * -Math.log(1 - random() * 0.999), n++) {
    const from = [random() * SIM.size, random() * SIM.size], to = [random() * SIM.size, random() * SIM.size];
    const payload = random() < SIM.heavyShare ? 3 + Math.floor(random() * 13) : 0.5 + Math.round(random() * 3) / 2;
    orders.push({id: "o" + n, at, from, to, payload, due: at + SIM.dueFrom + random() * SIM.dueSpan});
  }
  return orders;
}

function routeFor(vehicle, order) {
  const kind = KINDS[vehicle.kind], legs = [[vehicle.base, order.from], [order.from, order.to]];
  const length = legs.reduce((sum, [a, b]) => sum + distance(a, b), 0);
  const climb = legs.reduce((sum, [a, b]) => sum + Math.max(0, heightAt(b) - heightAt(a)), 0);
  const back = distance(order.to, vehicle.base), wind = Math.max(windAt(order.from), windAt(order.to), windAt(vehicle.base));
  const energy = length * kind.perMetre + climb * kind.perClimb;
  return {length, climb, wind, energy, back, returnEnergy: back * kind.perMetre, seconds: length / kind.speed + kind.climbSeconds * climb};
}

function featuresFor(vehicle, order, route, now) {
  return {seconds: route.seconds, length: route.length, energy: route.energy, climb: route.climb, wind: route.wind,
    load: 0, payload: order.payload, capacity: KINDS[vehicle.kind].payload, charge: vehicle.charge, slack: order.due - now - route.seconds};
}

const baselineBid = f => f.seconds + bidWeights.energy * f.energy + bidWeights.climb * f.climb + bidWeights.load * f.load + bidWeights.wind * f.wind;

function feasible(vehicle, order, route) {
  if (order.payload > KINDS[vehicle.kind].payload) return false;
  return vehicle.charge - route.energy * 1.25 - route.returnEnergy >= SIM.reserve;
}

function realEnergy(kind, trait, length, climb, wind) {
  return (length * kind.perMetre * trait.perDistance + climb * kind.perClimb * trait.perClimb) * (1 + kind.windEnergy * trait.wind * wind) / trait.health;
}

function outcome(seed, vehicle, order, route) {
  const kind = KINDS[vehicle.kind], trait = vehicle.trait, random = generator(mix(seed, order.id, vehicle.id));
  const seconds = (route.length / (kind.speed * trait.speed) * (1 + kind.windSlow * trait.wind * route.wind) + kind.climbSeconds * route.climb) * Math.exp(0.08 * gauss(random));
  const energy = realEnergy(kind, trait, route.length, route.climb, route.wind) * Math.exp(0.05 * gauss(random));
  const risk = 0.002 + kind.windRisk * (trait.wind * route.wind) ** 2 + kind.climbRisk * route.climb ** 2;
  const back = realEnergy(kind, trait, route.back, 0, route.wind);
  return {seconds, energy, back, failed: random() < risk || vehicle.charge - energy < SIM.stranded};
}

function offersFor(vehicles, order, now, policies) {
  return vehicles.filter(v => v.freeAt <= now).map(vehicle => {
    const route = routeFor(vehicle, order);
    if (!feasible(vehicle, order, route)) return null;
    const features = featuresFor(vehicle, order, route, now), baseline = baselineBid(features);
    const value = policies ? policies[vehicle.id].score(features, baseline) : baseline;
    return {vehicle, route, features, baseline, value};
  }).filter(Boolean);
}

const lowest = (offers, key) => offers.reduce((a, b) => b[key] < a[key] ? b : a);

function send(seed, order, offer, now, policies) {
  const {vehicle, route} = offer, result = outcome(seed, vehicle, order, route), arrive = now + result.seconds;
  vehicle.charge = Math.max(0, vehicle.charge - result.energy - (result.failed ? 0 : result.back));
  const recharge = vehicle.charge < SIM.chargeBelow ? (100 - vehicle.charge) / SIM.recharge : 0;
  vehicle.freeAt = arrive + route.back / KINDS[vehicle.kind].speed + recharge;
  if (recharge) vehicle.charge = 100;
  const predicted = policies ? policies[vehicle.id].predictEnergy(offer.features) : offer.features.energy;
  return {vehicle, doneAt: arrive, features: offer.features, predicted, took: result.seconds,
    result: {status: result.failed ? "failed" : "delivered", onTime: arrive <= order.due, energy: result.energy}};
}

function count(tally, result) {
  tally.reward += orderReward(result);
  if (result.status !== "delivered") { tally.failed += 1; return; }
  tally.delivered += 1;
  if (result.onTime) tally.onTime += 1;
}

function close(done, tally, policies, learn, record) {
  count(tally, done.result);
  const delivered = done.result.status === "delivered";
  if (delivered) tally.trips.push(done.took);
  if (delivered && record) record.push({vehicle: done.vehicle.id, nominal: done.features.energy, predicted: done.predicted, real: done.result.energy});
  if (learn && policies) policies[done.vehicle.id].learn({features: done.features, reward: orderReward(done.result), spent: done.result.energy, took: done.took, complete: delivered});
}

const middle = values => values.length ? [...values].sort((a, b) => a - b)[values.length >> 1] : null;

export function simulate({seed, policies = null, learn = false, traits = TRAITS, record = null}) {
  const vehicles = FLEET.map(v => ({...v, trait: traits?.[v.id] ?? NOMINAL, charge: 100, freeAt: 0})), queue = ordersFor(seed), pending = [], closing = [];
  const tally = {orders: 0, reward: 0, delivered: 0, onTime: 0, failed: 0, expired: 0, assigned: 0, contested: 0, changed: 0, trips: []};
  const end = SIM.hours * 3600;
  for (let now = 0, next = 0; (now < end || pending.length || closing.length) && now < end * 3; now += SIM.step) {
    while (next < queue.length && queue[next].at <= now && now < end) { pending.push(queue[next++]); tally.orders += 1; }
    for (const done of closing.filter(c => c.doneAt <= now)) close(done, tally, policies, learn, record);
    closing.splice(0, closing.length, ...closing.filter(c => c.doneAt > now));
    const stale = pending.filter(o => now - o.at > SIM.expire).length;
    for (let k = 0; k < stale; k++) count(tally, {status: "failed"});
    tally.expired += stale;
    pending.splice(0, pending.length, ...pending.filter(o => now - o.at <= SIM.expire));
    for (let k = 0; k < pending.length; k++) {
      const offers = offersFor(vehicles, pending[k], now, policies);
      if (!offers.length) continue;
      const best = lowest(offers, "value");
      tally.assigned += 1;
      if (offers.length > 1) tally.contested += 1;
      if (best !== lowest(offers, "baseline")) tally.changed += 1;
      closing.push(send(seed, pending[k], best, now, policies));
      pending.splice(k--, 1);
    }
  }
  const per = value => value / tally.orders;
  return {seed, orders: tally.orders, rewardPerOrder: per(tally.reward), onTimeRate: per(tally.onTime), failRate: per(tally.failed), expired: tally.expired,
    contestedShare: tally.contested / tally.assigned, changedShare: tally.changed / tally.assigned, medianTrip: middle(tally.trips)};
}

const memoryStore = () => {
  const values = {};
  return {get: key => values[key] ?? null, set: (key, value) => { values[key] = value; }};
};

export const policiesFor = (seed, store = memoryStore()) => Object.fromEntries(FLEET.map(v => [v.id, createPolicy({id: v.id, kind: v.kind, store, seed, place: "sim"})]));

export const spread = values => {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return {mean, sd: Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, values.length - 1)), min: Math.min(...values), max: Math.max(...values)};
};

export const seeds = (from, count) => Array.from({length: count}, (_, k) => from + k);

function trained(train, traits) {
  const fleet = policiesFor(0);
  for (const seed of train) simulate({seed, policies: fleet, learn: true, traits});
  return fleet;
}

const machineWeights = policy => { const m = policy.machine(); return [...m.energy, ...m.seconds]; };

export function calibrate(train, traits = TRAITS) {
  const runs = train.map(seed => simulate({seed, traits}));
  return {medianTrip: middle(runs.map(r => r.medianTrip)), failRate: spread(runs.map(r => r.failRate)).mean, onTimeRate: spread(runs.map(r => r.onTimeRate)).mean};
}

function energyErrors(record) {
  const byVehicle = {};
  for (const {vehicle, nominal, predicted, real} of record) {
    const row = byVehicle[vehicle] ??= {trips: 0, predicted: 0, nominal: 0};
    row.trips += 1;
    row.predicted += Math.abs(Math.log(predicted / real));
    row.nominal += Math.abs(Math.log(nominal / real));
  }
  return Object.fromEntries(Object.entries(byVehicle).map(([id, row]) => [id, {trips: row.trips, predicted: row.predicted / row.trips, nominal: row.nominal / row.trips}]));
}

export function compare({train = seeds(1, 20), second = seeds(21, 20), test = seeds(9101, 30), traits = TRAITS} = {}) {
  const warm = trained(train, traits), twin = trained(second, traits);
  const snapshot = read => Object.fromEntries(Object.entries(warm).map(([id, policy]) => [id, read(policy)]));
  const trainedWeights = snapshot(p => p.weights()), updates = snapshot(p => p.updates), words = snapshot(p => p.summary().words);
  const machines = {first: snapshot(machineWeights), second: Object.fromEntries(Object.entries(twin).map(([id, policy]) => [id, machineWeights(policy)]))};
  const runs = {baseline: [], untrained: [], fresh: [], warm: []}, record = [];
  for (const seed of test) {
    runs.baseline.push(simulate({seed, traits}));
    runs.untrained.push(simulate({seed, traits, policies: policiesFor(seed)}));
    runs.fresh.push(simulate({seed, traits, policies: policiesFor(seed), learn: true}));
    runs.warm.push(simulate({seed, traits, policies: warm, learn: true, record}));
  }
  const summary = Object.fromEntries(Object.entries(runs).map(([name, list]) => [name, {
    rewardPerOrder: spread(list.map(r => r.rewardPerOrder)), onTimeRate: spread(list.map(r => r.onTimeRate)), failRate: spread(list.map(r => r.failRate)),
    paired: spread(list.map((r, i) => r.rewardPerOrder - runs.baseline[i].rewardPerOrder)),
    contestedShare: spread(list.map(r => r.contestedShare)), changedShare: spread(list.map(r => r.changedShare))
  }]));
  const learned = snapshot(p => p.machine());
  return {summary, trainedWeights, updates, words, machines, learned, energy: energyErrors(record), judged: test.length};
}

const gap = (a, b) => Math.hypot(...a.map((value, i) => value - b[i]));

export function machineSpread(machines) {
  return Object.fromEntries(["drone", "rover"].map(kind => {
    const ids = FLEET.filter(v => v.kind === kind).map(v => v.id);
    const same = ids.map(id => gap(machines.first[id], machines.second[id]));
    const other = ids.flatMap(i => ids.filter(j => j !== i).map(j => gap(machines.first[i], machines.second[j])));
    return [kind, {sameVehicle: spread(same).mean, otherVehicle: spread(other).mean}];
  }));
}
