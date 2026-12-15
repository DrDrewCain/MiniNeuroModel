import {createPolicy} from "./policy.js";
import {orderReward} from "./ledger.js";
import {bidWeights} from "./dispatch.js";

export const SIM = Object.freeze({size: 4000, hours: 8, step: 5, every: 150, expire: 1200, reserve: 20, recharge: 0.6, chargeBelow: 60, heavyShare: 0.3});

export const FLEET = Object.freeze([
  {id: "D1", kind: "drone", base: [800, 2000]}, {id: "D2", kind: "drone", base: [3200, 2000], windFrailty: 2},
  {id: "D3", kind: "drone", base: [2000, 800]}, {id: "D4", kind: "drone", base: [2000, 3200]},
  {id: "R1", kind: "rover", base: [1000, 1000]}, {id: "R2", kind: "rover", base: [3000, 1000]}, {id: "R3", kind: "rover", base: [2000, 3400]}
]);

const KINDS = Object.freeze({
  drone: {speed: 14, payload: 2, perMetre: 0.011, perClimb: 0, windSlow: 0.05, climbSeconds: 0, windRisk: 0.0028, climbRisk: 0},
  rover: {speed: 3, payload: 20, perMetre: 0.005, perClimb: 0.08, windSlow: 0, climbSeconds: 6, windRisk: 0, climbRisk: 0.000025}
});

export function generator(seed) {
  let t = seed >>> 0;
  return () => { t = (t + 0x6D2B79F5) >>> 0; let r = Math.imul(t ^ t >>> 15, 1 | t); r ^= r + Math.imul(r ^ r >>> 7, 61 | r); return ((r ^ r >>> 14) >>> 0) / 4294967296; };
}

const mix = (...parts) => parts.reduce((h, part) => Math.imul(h ^ (typeof part === "number" ? part : [...String(part)].reduce((a, c) => Math.imul(a ^ c.codePointAt(0), 16777619), 2166136261)), 2654435761) >>> 0, 0x9E3779B9);
const smooth = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export const windAt = ([x]) => 9 * smooth(0, SIM.size, x);
export const heightAt = ([, z]) => 140 * smooth(1500, SIM.size, z);

function ordersFor(seed) {
  const random = generator(mix(seed, "orders")), orders = [];
  for (let at = 0, n = 0; at < SIM.hours * 3600; at += SIM.every * -Math.log(1 - random() * 0.999), n++) {
    const from = [random() * SIM.size, random() * SIM.size], to = [random() * SIM.size, random() * SIM.size];
    const payload = random() < SIM.heavyShare ? 3 + Math.floor(random() * 13) : 0.5 + Math.round(random() * 3) / 2;
    orders.push({id: "o" + n, at, from, to, payload, due: at + 300 + random() * 1200});
  }
  return orders;
}

function routeFor(vehicle, order) {
  const kind = KINDS[vehicle.kind], legs = [[vehicle.base, order.from], [order.from, order.to]];
  const length = legs.reduce((sum, [a, b]) => sum + distance(a, b), 0);
  const climb = legs.reduce((sum, [a, b]) => sum + Math.max(0, heightAt(b) - heightAt(a)), 0);
  const back = distance(order.to, vehicle.base), wind = Math.max(windAt(order.from), windAt(order.to), windAt(vehicle.base));
  const energy = length * kind.perMetre + climb * kind.perClimb;
  return {length, climb, wind, energy, back, returnEnergy: back * kind.perMetre, seconds: length / kind.speed};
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

function outcome(seed, vehicle, order, route) {
  const kind = KINDS[vehicle.kind], random = generator(mix(seed, order.id, vehicle.id));
  const noise = Math.exp(0.12 * Math.sqrt(-2 * Math.log(Math.max(random(), 1e-12))) * Math.cos(2 * Math.PI * random()));
  const seconds = (route.seconds * (1 + kind.windSlow * route.wind) + kind.climbSeconds * route.climb) * noise;
  const risk = 0.005 + kind.windRisk * (vehicle.windFrailty ?? 1) * route.wind ** 2 + kind.climbRisk * route.climb ** 2;
  return {seconds, energy: route.energy * (1 + 0.03 * route.wind * (vehicle.kind === "drone" ? 1 : 0)) * noise, failed: random() < risk};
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

function send(seed, order, offer, now) {
  const {vehicle, route} = offer, result = outcome(seed, vehicle, order, route), arrive = now + result.seconds;
  vehicle.charge -= result.energy + route.returnEnergy;
  const recharge = vehicle.charge < SIM.chargeBelow ? (100 - vehicle.charge) / SIM.recharge : 0;
  vehicle.freeAt = arrive + route.back / KINDS[vehicle.kind].speed + recharge;
  if (recharge) vehicle.charge = 100;
  return {vehicle, doneAt: arrive, features: offer.features, result: {status: result.failed ? "failed" : "delivered", onTime: arrive <= order.due, energy: result.energy}};
}

function count(tally, result) {
  tally.reward += orderReward(result);
  if (result.status !== "delivered") { tally.failed += 1; return; }
  tally.delivered += 1;
  if (result.onTime) tally.onTime += 1;
}

export function simulate({seed, policies = null, learn = false}) {
  const vehicles = FLEET.map(v => ({...v, charge: 100, freeAt: 0})), queue = ordersFor(seed), pending = [], closing = [];
  const tally = {orders: 0, reward: 0, delivered: 0, onTime: 0, failed: 0, expired: 0, assigned: 0, contested: 0, changed: 0};
  const end = SIM.hours * 3600;
  for (let now = 0, next = 0; (now < end || pending.length || closing.length) && now < end * 3; now += SIM.step) {
    while (next < queue.length && queue[next].at <= now && now < end) { pending.push(queue[next++]); tally.orders += 1; }
    for (const done of closing.filter(c => c.doneAt <= now)) {
      count(tally, done.result);
      if (learn && policies) policies[done.vehicle.id].learn({features: done.features, reward: orderReward(done.result)});
    }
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
      closing.push(send(seed, pending[k], best, now));
      pending.splice(k--, 1);
    }
  }
  const per = value => value / tally.orders;
  return {seed, orders: tally.orders, rewardPerOrder: per(tally.reward), onTimeRate: per(tally.onTime), failRate: per(tally.failed), expired: tally.expired,
    contestedShare: tally.contested / tally.assigned, changedShare: tally.changed / tally.assigned};
}

const memoryStore = () => {
  const values = {};
  return {get: key => values[key] ?? null, set: (key, value) => { values[key] = value; }};
};

export const policiesFor = (seed, store = memoryStore()) => Object.fromEntries(FLEET.map(v => [v.id, createPolicy({id: v.id, kind: v.kind, store, seed, place: "sim"})]));

const spread = values => {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return {mean, sd: Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, values.length - 1)), min: Math.min(...values), max: Math.max(...values)};
};

const seeds = (from, count) => Array.from({length: count}, (_, k) => from + k);

export function compare({train = seeds(1, 20), test = seeds(701, 30)} = {}) {
  const warm = policiesFor(0);
  for (const seed of train) simulate({seed, policies: warm, learn: true});
  const snapshot = read => Object.fromEntries(Object.entries(warm).map(([id, policy]) => [id, read(policy)]));
  const trainedWeights = snapshot(p => p.weights()), updates = snapshot(p => p.updates), words = snapshot(p => p.summary().words);
  const runs = {baseline: [], untrained: [], fresh: [], warm: []};
  for (const seed of test) {
    runs.baseline.push(simulate({seed}));
    runs.untrained.push(simulate({seed, policies: policiesFor(seed)}));
    runs.fresh.push(simulate({seed, policies: policiesFor(seed), learn: true}));
    runs.warm.push(simulate({seed, policies: warm, learn: true}));
  }
  const summary = Object.fromEntries(Object.entries(runs).map(([name, list]) => [name, {
    rewardPerOrder: spread(list.map(r => r.rewardPerOrder)), onTimeRate: spread(list.map(r => r.onTimeRate)), failRate: spread(list.map(r => r.failRate)),
    paired: spread(list.map((r, i) => r.rewardPerOrder - runs.baseline[i].rewardPerOrder)),
    contestedShare: spread(list.map(r => r.contestedShare)), changedShare: spread(list.map(r => r.changedShare))
  }]));
  return {summary, trainedWeights, updates, words};
}
