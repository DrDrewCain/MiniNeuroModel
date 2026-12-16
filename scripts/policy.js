import {bidWeights} from "./dispatch.js";

export const POLICY = Object.freeze({version: 2, rate: 0.05, minRate: 0.004, rateHalfLife: 400, clip: 2, errorLimit: 3, expected: 1, featureLimit: 4, wordsFrom: 0.05, words: 3,
  machineRate: 0.2, machineMinRate: 0.02, machineClip: 1, maxShare: 0.35, explore: 0.03, machineWordsFrom: 0.05, minSpread: 0.1});

export const FEATURES = Object.freeze(["bias", "trip", "energy", "chargeAfter", "climb", "wind", "load", "slack", "windTrip", "climbLoad", "energyLow"]);

export const SCALES = Object.freeze({
  drone: {seconds: 120, climb: 30, slack: 120, wind: 8},
  rover: {seconds: 480, climb: 6, slack: 480, wind: 8},
  android: {seconds: 480, climb: 4, slack: 480, wind: 8},
  walker: {seconds: 480, climb: 4, slack: 480, wind: 8},
  default: {seconds: 240, climb: 15, slack: 240, wind: 8}
});

const WORDS = Object.freeze({
  bias: ["earns less than the baseline expects", "earns more than the baseline expects"],
  trip: ["prefers short trips", "takes long trips"],
  energy: ["saves charge", "spends charge freely"],
  chargeAfter: ["copes running low on charge", "does better with charge to spare"],
  climb: ["avoids long climbs", "takes long climbs"],
  wind: ["avoids strong wind", "copes with wind"],
  load: ["prefers light loads", "carries heavy loads well"],
  slack: ["takes tight deadlines", "wants slack before the deadline"],
  windTrip: ["avoids long windy trips", "takes long windy trips"],
  climbLoad: ["avoids climbing with a load", "climbs well with a load"],
  energyLow: ["avoids draining a low battery", "copes with a low battery"]
});

const clamp = (value, limit) => Math.max(-limit, Math.min(limit, value));
const finite = value => Number.isFinite(value) ? value : 0;

export function featureVector(kind, features) {
  const scale = SCALES[kind] ?? SCALES.default, f = features ?? {};
  const trip = finite(f.seconds) / scale.seconds, energy = finite(f.energy) / 25;
  const after = ((Number.isFinite(f.charge) ? f.charge : 100) - finite(f.energy)) / 100;
  const climb = finite(f.climb) / scale.climb, wind = finite(f.wind) / scale.wind;
  const load = finite(f.capacity) > 0 ? finite(f.payload) / f.capacity : 0;
  const slack = finite(f.slack) / scale.slack;
  return [1, trip, energy, after, climb, wind, load, slack, wind * trip, climb * load, energy * (1 - after)].map(v => clamp(v, POLICY.featureLimit));
}

const spreadAt = (count, sum, squares, i) => count > 1 ? Math.sqrt(Math.max(0, squares[i] / count - (sum[i] / count) ** 2)) : 0;

export function describeWeights(weights, spreads = null) {
  return FEATURES.filter(name => name !== "bias").map(name => ({name, value: weights[name] ?? 0}))
    .filter(({name, value}) => Math.abs(value) >= POLICY.wordsFrom && (!spreads || (spreads[name] ?? 0) >= POLICY.minSpread))
    .sort((a, b) => Math.abs(b.value) - Math.abs(a.value))
    .slice(0, POLICY.words)
    .map(({name, value}) => WORDS[name][value > 0 ? 1 : 0]);
}

const machineVector = (kind, f) => {
  const scale = SCALES[kind] ?? SCALES.default;
  return [1, clamp(finite(f.wind) / scale.wind, POLICY.featureLimit), clamp(finite(f.climb) / scale.climb, POLICY.featureLimit)];
};

const percentOff = factor => Math.round(Math.abs(factor - 1) * 100) + "%";

const usualPoint = ({trips, sum}) => [1, trips ? sum[0] / trips : 0, trips ? sum[1] / trips : 0];
const factorAt = (head, point) => Math.exp(clamp(head.reduce((total, weight, i) => total + weight * point[i], 0), POLICY.machineClip));

function effectOf(head, seen, input) {
  const spread = spreadAt(seen.trips, seen.sum, seen.squares, input);
  return spread >= POLICY.minSpread ? head[input + 1] * spread : 0;
}

export function describeMachine({energy, seconds, energyTrips, timeTrips, seen}) {
  const words = [], point = usualPoint(seen), charge = factorAt(energy, point), pace = factorAt(seconds, point);
  if (energyTrips && Math.abs(charge - 1) >= POLICY.machineWordsFrom) words.push("uses " + percentOff(charge) + (charge > 1 ? " more" : " less") + " charge than rated");
  if (timeTrips && Math.abs(pace - 1) >= POLICY.machineWordsFrom) words.push("runs " + percentOff(pace) + (pace > 1 ? " slower" : " faster") + " than rated");
  if (energyTrips && effectOf(energy, seen, 0) >= POLICY.machineWordsFrom) words.push("drains faster in wind");
  if (energyTrips && effectOf(energy, seen, 1) >= POLICY.machineWordsFrom) words.push("drains faster on climbs");
  if (timeTrips && effectOf(seconds, seen, 0) >= POLICY.machineWordsFrom) words.push("slows down in wind");
  return words;
}

export function teaches(trip) {
  return trip?.outcome === "delivered" && trip.job?.offer === 1 && trip.job?.placed === "auto";
}

export function learnFromLedger(ledger, policyFor) {
  return ledger.onClose(report => {
    if (report.status === "cancelled" || report.kind !== "deliver" || report.by === "user" || !report.vehicle || !report.features) return;
    policyFor(report.vehicle)?.learn({features: report.features, reward: report.reward, spent: report.spent, took: report.took, complete: report.status === "delivered"});
  });
}

function hashText(text) {
  let h = 2166136261;
  for (const c of String(text)) h = Math.imul(h ^ c.codePointAt(0), 16777619);
  return h >>> 0;
}

function generator(seed) {
  let t = seed >>> 0;
  return () => { t = (t + 0x6D2B79F5) >>> 0; let r = Math.imul(t ^ t >>> 15, 1 | t); r ^= r + Math.imul(r ^ r >>> 7, 61 | r); return ((r ^ r >>> 14) >>> 0) / 4294967296; };
}

const freshMachine = () => ({energyTrips: 0, timeTrips: 0, energy: [0, 0, 0], seconds: [0, 0, 0], seen: {trips: 0, sum: [0, 0], squares: [0, 0]}});
const freshInputs = () => ({orders: 0, sum: FEATURES.map(() => 0), squares: FEATURES.map(() => 0)});
const fresh = () => ({version: POLICY.version, weights: Object.fromEntries(FEATURES.map(name => [name, 0])), updates: 0, reward: 0, expected: 0, machine: freshMachine(), inputs: freshInputs()});
const finiteList = (list, length) => Array.isArray(list) && list.length === length && list.every(Number.isFinite);
const validTally = (tally, count, length) => Boolean(tally) && typeof tally === "object" && Number.isInteger(tally[count]) && tally[count] >= 0 && finiteList(tally.sum, length) && finiteList(tally.squares, length);
const validHead = head => Array.isArray(head) && head.length === 3 && head.every(value => Number.isFinite(value) && Math.abs(value) <= POLICY.machineClip);

function validMachine(machine) {
  if (!machine || typeof machine !== "object") return false;
  return Number.isInteger(machine.energyTrips) && machine.energyTrips >= 0 && Number.isInteger(machine.timeTrips) && machine.timeTrips >= 0 && validHead(machine.energy) && validHead(machine.seconds) && validTally(machine.seen, "trips", 2);
}

function validState(value) {
  if (!value || typeof value !== "object" || value.version !== POLICY.version) return false;
  if (!value.weights || !FEATURES.every(name => Number.isFinite(value.weights[name]) && Math.abs(value.weights[name]) <= POLICY.clip)) return false;
  return Number.isInteger(value.updates) && value.updates >= 0 && Number.isFinite(value.reward) && Number.isFinite(value.expected) && validMachine(value.machine) && validTally(value.inputs, "orders", FEATURES.length);
}

function readStored(store, key) {
  let value;
  try { value = store.get(key); } catch { return null; }
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return null; }
  }
  return validState(value) ? structuredClone(value) : null;
}

export function createPolicy({id, kind, store, seed = 0, place = "default"}) {
  const key = "minimac.policy.v" + POLICY.version + "." + place + "." + id;
  let state = readStored(store, key) ?? fresh();
  const random = generator(hashText(id) ^ seed);

  function save() {
    try { store.set(key, JSON.stringify(state)); } catch { return; }
  }

  const lean = features => featureVector(kind, features).reduce((sum, value, i) => sum + value * state.weights[FEATURES[i]], 0);
  const predict = features => POLICY.expected + lean(features);

  const trips = () => state.machine.energyTrips + state.machine.timeTrips;
  const ratio = (head, features) => Math.exp(clamp(machineVector(kind, features).reduce((sum, value, i) => sum + value * head[i], 0), POLICY.machineClip));
  const predictEnergy = features => finite(features.energy) * ratio(state.machine.energy, features);
  const predictSeconds = features => finite(features.seconds) * ratio(state.machine.seconds, features);
  const lowest = floor => trips() === 0 ? floor : floor * (1 - POLICY.maxShare);

  function gauss() {
    const u = Math.max(random(), 1e-12), v = random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  function plan(features, baseline) {
    if (!Number.isFinite(baseline) || trips() === 0) return baseline;
    const shift = predictSeconds(features) - finite(features.seconds) + bidWeights.energy * (predictEnergy(features) - finite(features.energy));
    return baseline + clamp(shift, POLICY.maxShare * Math.abs(baseline));
  }

  function score(features, baseline) {
    if (!Number.isFinite(baseline) || trips() === 0) return baseline;
    const explored = plan(features, baseline) + POLICY.explore * Math.abs(baseline) * gauss() / Math.sqrt(trips());
    return baseline + clamp(explored - baseline, POLICY.maxShare * Math.abs(baseline));
  }

  function fit(head, count, features, target) {
    const vector = machineVector(kind, features), guess = vector.reduce((sum, value, i) => sum + value * head[i], 0);
    const rate = Math.max(POLICY.machineMinRate, POLICY.machineRate / (1 + count / POLICY.rateHalfLife));
    const size = 1 + vector.reduce((sum, value) => sum + value * value, 0), error = clamp(target - guess, POLICY.machineClip);
    return head.map((weight, i) => clamp(weight + rate * error * vector[i] / size, POLICY.machineClip));
  }

  function tally(target, count, values) {
    target[count] += 1;
    values.forEach((value, i) => { target.sum[i] += value; target.squares[i] += value * value; });
  }

  function learnMachine(features, spent, took) {
    const m = state.machine, before = trips();
    if (Number.isFinite(spent) && spent > 0 && finite(features.energy) > 0) { m.energy = fit(m.energy, m.energyTrips, features, Math.log(spent / features.energy)); m.energyTrips += 1; }
    if (Number.isFinite(took) && took > 0 && finite(features.seconds) > 0) { m.seconds = fit(m.seconds, m.timeTrips, features, Math.log(took / features.seconds)); m.timeTrips += 1; }
    if (trips() > before) tally(m.seen, "trips", machineVector(kind, features).slice(1));
  }

  function learn({features, reward, spent = null, took = null, complete = false}) {
    if (!Number.isFinite(reward) || !features || typeof features !== "object") return false;
    if (complete === true) learnMachine(features, spent, took);
    const vector = featureVector(kind, features), guess = predict(features), error = clamp(reward - guess, POLICY.errorLimit);
    const rate = Math.max(POLICY.minRate, POLICY.rate / (1 + state.updates / POLICY.rateHalfLife));
    const size = 1 + vector.reduce((sum, value) => sum + value * value, 0);
    FEATURES.forEach((name, i) => { state.weights[name] = clamp(state.weights[name] + rate * error * vector[i] / size, POLICY.clip); });
    tally(state.inputs, "orders", vector);
    state.updates += 1;
    state.reward += reward;
    state.expected += guess;
    save();
    return true;
  }

  const inputSpreads = () => Object.fromEntries(FEATURES.map((name, i) => [name, spreadAt(state.inputs.orders, state.inputs.sum, state.inputs.squares, i)]));

  function summary() {
    const orders = state.updates;
    return {updates: orders, words: [...describeMachine(state.machine), ...describeWeights(state.weights, inputSpreads())].slice(0, POLICY.words), rewardPerOrder: orders ? state.reward / orders : null, expectedPerOrder: orders ? state.expected / orders : null};
  }

  function reset() {
    state = fresh();
    save();
  }

  return {score, plan, lowest, learn, predict, predictEnergy, predictSeconds, summary, reset, id, kind,
    weights: () => ({...state.weights}), machine: () => structuredClone(state.machine), get updates() { return state.updates; }};
}
