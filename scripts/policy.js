export const POLICY = Object.freeze({version: 1, rate: 0.05, minRate: 0.004, rateHalfLife: 400, clip: 2, errorLimit: 3, explore: 0.12,
  secondsPerReward: 600, maxShift: 600, expected: 1, featureLimit: 4, wordsFrom: 0.05, words: 3});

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

export function describeWeights(weights) {
  return FEATURES.map(name => ({name, value: weights[name] ?? 0}))
    .filter(({value}) => Math.abs(value) >= POLICY.wordsFrom)
    .sort((a, b) => Math.abs(b.value) - Math.abs(a.value))
    .slice(0, POLICY.words)
    .map(({name, value}) => WORDS[name][value > 0 ? 1 : 0]);
}

export function learnFromLedger(ledger, policyFor) {
  return ledger.onClose(report => {
    if (report.kind !== "deliver" || report.by === "user" || !report.vehicle || !report.features) return;
    policyFor(report.vehicle)?.learn({features: report.features, reward: report.reward});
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

const fresh = () => ({version: POLICY.version, weights: Object.fromEntries(FEATURES.map(name => [name, 0])), updates: 0, reward: 0, expected: 0});

function validState(value) {
  if (!value || typeof value !== "object" || value.version !== POLICY.version) return false;
  if (!value.weights || !FEATURES.every(name => Number.isFinite(value.weights[name]) && Math.abs(value.weights[name]) <= POLICY.clip)) return false;
  return Number.isInteger(value.updates) && value.updates >= 0 && Number.isFinite(value.reward) && Number.isFinite(value.expected);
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

  function noise() {
    const u = Math.max(random(), 1e-12), v = random();
    return POLICY.explore / Math.sqrt(state.updates) * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  function score(features, baseline) {
    if (!Number.isFinite(baseline) || state.updates === 0) return baseline;
    return baseline - clamp(POLICY.secondsPerReward * (lean(features) + noise()), POLICY.maxShift);
  }

  function learn({features, reward}) {
    if (!Number.isFinite(reward) || !features || typeof features !== "object") return false;
    const vector = featureVector(kind, features), guess = predict(features), error = clamp(reward - guess, POLICY.errorLimit);
    const rate = Math.max(POLICY.minRate, POLICY.rate / (1 + state.updates / POLICY.rateHalfLife));
    const size = 1 + vector.reduce((sum, value) => sum + value * value, 0);
    FEATURES.forEach((name, i) => { state.weights[name] = clamp(state.weights[name] + rate * error * vector[i] / size, POLICY.clip); });
    state.updates += 1;
    state.reward += reward;
    state.expected += guess;
    save();
    return true;
  }

  function summary() {
    const orders = state.updates;
    return {updates: orders, words: describeWeights(state.weights), rewardPerOrder: orders ? state.reward / orders : null, expectedPerOrder: orders ? state.expected / orders : null};
  }

  function reset() {
    state = fresh();
    save();
  }

  return {score, learn, predict, summary, reset, weights: () => ({...state.weights}), get updates() { return state.updates; }, get reach() { return state.updates > 0 ? POLICY.maxShift : 0; }, id, kind};
}
