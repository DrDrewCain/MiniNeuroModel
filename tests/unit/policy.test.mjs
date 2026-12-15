import test from "node:test";
import assert from "node:assert/strict";
import {createPolicy, featureVector, describeWeights, learnFromLedger, FEATURES, POLICY} from "../../scripts/policy.js";
import {createLedger} from "../../scripts/ledger.js";

const memory = () => {
  const values = {};
  return {values, get: key => values[key] ?? null, set: (key, value) => { values[key] = value; }};
};
const trip = (extra = {}) => ({seconds: 140, length: 600, energy: 9, climb: 12, wind: 2, load: 0, payload: 1, capacity: 2, charge: 80, slack: 120, ...extra});
const seeded = seed => {
  let t = seed >>> 0;
  return () => { t = (t + 0x6D2B79F5) >>> 0; let r = Math.imul(t ^ t >>> 15, 1 | t); r ^= r + Math.imul(r ^ r >>> 7, 61 | r); return ((r ^ r >>> 14) >>> 0) / 4294967296; };
};
const make = (id = "D1", store = memory(), seed = 7, place = "city:Chicago", kind = "drone") => createPolicy({id, kind, store, seed, place});

test("an untrained policy bids exactly the baseline and predicts the plain reward of one clean order", () => {
  const policy = make(), random = seeded(3);
  for (let k = 0; k < 200; k++) {
    const features = trip({seconds: 20 + 400 * random(), wind: 9 * random(), climb: 60 * random(), slack: random() < 0.2 ? null : 600 * random() - 100});
    const baseline = 30 + 900 * random();
    assert.equal(policy.score(features, baseline), baseline);
    assert.equal(policy.predict(features), POLICY.expected);
  }
  assert.equal(policy.updates, 0);
});

test("a policy learns from its own outcomes that windy trips earn less and bids them higher", () => {
  const policy = make(), random = seeded(11), baseline = 200;
  const truth = features => POLICY.expected - 0.12 * features.wind;
  const held = Array.from({length: 50}, () => trip({wind: 8 * random(), seconds: 60 + 200 * random()}));
  const error = () => held.reduce((sum, f) => sum + (policy.predict(f) - truth(f)) ** 2, 0) / held.length;
  const before = error();
  for (let k = 0; k < 1500; k++) {
    const features = trip({wind: 8 * random(), seconds: 60 + 200 * random()});
    assert.equal(policy.learn({features, reward: truth(features)}), true);
  }
  assert.ok(error() < before / 10, "error " + error().toFixed(4) + " from " + before.toFixed(4));
  assert.ok(policy.weights().wind < -0.2, "wind weight " + policy.weights().wind);
  const calm = policy.predict(trip({wind: 0})), gusty = policy.predict(trip({wind: 8}));
  assert.ok(gusty < calm - 0.45, "learned gap " + (calm - gusty).toFixed(2) + " of a true 0.96");
  assert.ok(policy.score(trip({wind: 8}), baseline) > policy.score(trip({wind: 0}), baseline));
});

test("with trips at their real sizes the model predicts unseen outcomes better than a constant, and no worse when there is nothing to learn", () => {
  const random = seeded(31);
  const drawTrip = () => trip({seconds: 60 + 400 * random(), energy: 5 + 30 * random(), climb: 140 * random(), wind: 9 * random(), charge: 40 + 60 * random(), slack: 1500 * random() - 200});
  const windy = f => random() < 0.005 + 0.0028 * f.wind ** 2 ? -1 : 1.5 - 0.02 * f.energy;
  const coin = () => random() < 0.3 ? -1 : 1.4;
  for (const [name, outcome] of [["wind risk", windy], ["pure chance", coin]]) {
    const policy = make("D1", memory(), 3), seen = Array.from({length: 600}, drawTrip), unseen = Array.from({length: 600}, drawTrip);
    for (const f of seen) policy.learn({features: f, reward: outcome(f)});
    const rewards = unseen.map(f => outcome(f)), mean = rewards.reduce((a, b) => a + b, 0) / rewards.length;
    const constant = rewards.reduce((sum, r) => sum + (r - mean) ** 2, 0) / rewards.length;
    const model = unseen.reduce((sum, f, i) => sum + (policy.predict(f) - rewards[i]) ** 2, 0) / rewards.length;
    assert.ok(model < constant * (name === "wind risk" ? 0.97 : 1.05), name + ": model " + model.toFixed(3) + " against constant " + constant.toFixed(3));
  }
});

test("one step moves the weights by a bounded amount and they never pass the clip", () => {
  const policy = make();
  const before = policy.weights();
  policy.learn({features: trip(), reward: 1e9});
  const after = policy.weights();
  for (const name of FEATURES) assert.ok(Math.abs(after[name] - before[name]) <= POLICY.rate * POLICY.errorLimit + 1e-12, name);
  for (let k = 0; k < 3000; k++) policy.learn({features: trip({wind: 9, climb: 200}), reward: k % 2 ? 1e6 : -1e6});
  for (const value of Object.values(policy.weights())) assert.ok(Math.abs(value) <= POLICY.clip);
});

test("a learned bid never moves further from the baseline than the cap, however extreme the model", () => {
  const policy = make(), random = seeded(41);
  for (let k = 0; k < 4000; k++) policy.learn({features: trip({wind: 9, climb: 300, seconds: 2000, slack: -5000}), reward: k % 3 ? -1e6 : 1e6});
  for (let k = 0; k < 500; k++) {
    const baseline = 10 + 2000 * random(), features = trip({wind: 12 * random(), climb: 400 * random(), seconds: 3000 * random(), slack: 6000 * random() - 3000});
    assert.ok(Math.abs(policy.score(features, baseline) - baseline) <= POLICY.maxShift + 1e-9);
  }
  assert.equal(policy.score(trip(), Infinity), Infinity);
  assert.equal(policy.reach, POLICY.maxShift);
  assert.equal(make("D9").reach, 0);
});

test("vehicles never share weights, even in one store, and each persists under its own key per place", () => {
  const store = memory(), d1 = make("D1", store), d2 = make("D2", store);
  const quiet = d2.weights();
  for (let k = 0; k < 50; k++) d1.learn({features: trip({wind: 6}), reward: -1});
  assert.deepEqual(d2.weights(), quiet);
  assert.equal(d2.score(trip({wind: 6}), 150), 150);
  assert.ok(Object.keys(store.values).includes("minimac.policy.v1.city:Chicago.D1"));
  assert.ok(!Object.keys(store.values).includes("minimac.policy.v1.city:Chicago.D2"));
  const again = make("D1", store);
  assert.deepEqual(again.weights(), d1.weights());
  assert.equal(again.updates, 50);
  assert.equal(make("D1", store, 7, "city:Sydney").updates, 0);
});

test("a corrupt or older stored policy is ignored and a throwing store never breaks bidding", () => {
  const key = "minimac.policy.v1.city:Chicago.D1";
  for (const value of ["{bad", "null", JSON.stringify({version: 0, weights: {}, updates: 3}), JSON.stringify({version: 1, weights: {bias: "x"}, updates: 2}), JSON.stringify({version: 1, weights: {bias: 99}, updates: 2})]) {
    const store = memory();
    store.values[key] = value;
    const policy = make("D1", store);
    assert.equal(policy.updates, 0, value);
    assert.equal(policy.score(trip(), 321), 321);
  }
  const broken = {get: () => { throw new Error("denied"); }, set: () => { throw new Error("full"); }};
  const policy = createPolicy({id: "D1", kind: "drone", store: broken, seed: 1, place: "x"});
  assert.equal(policy.learn({features: trip(), reward: 1}), true);
  assert.ok(Number.isFinite(policy.score(trip(), 100)));
});

test("exploration is seeded, absent before the first lesson and fades as lessons add up", () => {
  const teach = (policy, count) => { for (let k = 0; k < count; k++) policy.learn({features: trip({wind: k % 9}), reward: POLICY.expected}); };
  const spread = (policy, n = 400) => {
    const bids = Array.from({length: n}, () => policy.score(trip(), 120) - (120 - POLICY.secondsPerReward * (policy.predict(trip()) - POLICY.expected)));
    const mean = bids.reduce((a, b) => a + b, 0) / n;
    return Math.sqrt(bids.reduce((a, b) => a + (b - mean) ** 2, 0) / n);
  };
  const a = make("D1", memory(), 9), b = make("D1", memory(), 9), c = make("D1", memory(), 10);
  teach(a, 5); teach(b, 5); teach(c, 5);
  const bidsA = Array.from({length: 20}, () => a.score(trip(), 120)), bidsB = Array.from({length: 20}, () => b.score(trip(), 120)), bidsC = Array.from({length: 20}, () => c.score(trip(), 120));
  assert.deepEqual(bidsA, bidsB);
  assert.notDeepEqual(bidsA, bidsC);
  const early = spread(a);
  teach(a, 2000);
  const late = spread(a);
  assert.ok(early > 0 && late < early / 4, "spread " + early.toFixed(2) + " then " + late.toFixed(2));
});

test("reset returns a vehicle to the baseline and forgets what it stored", () => {
  const store = memory(), policy = make("D1", store);
  for (let k = 0; k < 20; k++) policy.learn({features: trip({climb: 50}), reward: -1});
  policy.reset();
  assert.equal(policy.updates, 0);
  assert.equal(policy.score(trip({climb: 50}), 90), 90);
  assert.equal(make("D1", store).updates, 0);
});

test("bad numbers never reach the weights", () => {
  const policy = make();
  assert.equal(policy.learn({features: trip(), reward: Number.NaN}), false);
  assert.equal(policy.learn({features: null, reward: 1}), false);
  assert.equal(policy.learn({features: "far", reward: 1}), false);
  assert.equal(policy.learn({reward: 1}), false);
  assert.equal(policy.updates, 0);
  assert.deepEqual(Object.values(policy.weights()), FEATURES.map(() => 0));
  assert.equal(policy.learn({features: trip({wind: Number.NaN, climb: undefined, charge: null, slack: Infinity}), reward: 1}), true);
  assert.ok(Object.values(policy.weights()).every(Number.isFinite));
  assert.ok(featureVector("drone", trip({wind: Number.NaN})).every(Number.isFinite));
});

test("features sit on a sensible scale for each kind so a slow rover and a fast drone read alike", () => {
  const drone = featureVector("drone", trip({seconds: 120, climb: 30, slack: 120}));
  const rover = featureVector("rover", trip({seconds: 480, climb: 6, slack: 480}));
  const at = name => FEATURES.indexOf(name);
  assert.ok(Math.abs(drone[at("trip")] - rover[at("trip")]) < 0.25);
  assert.ok(Math.abs(drone[at("slack")] - rover[at("slack")]) < 0.25);
  assert.ok(featureVector("rover", trip({seconds: 1e7})).every(v => Math.abs(v) <= POLICY.featureLimit));
  assert.equal(featureVector("drone", trip())[at("bias")], 1);
});

test("the summary sets what a vehicle earned per order beside what its own model expected for those orders", () => {
  const policy = make();
  assert.deepEqual(policy.summary(), {updates: 0, words: [], rewardPerOrder: null, expectedPerOrder: null});
  const expected = [];
  for (const reward of [1.5, -1, 1.4, 1.5]) {
    expected.push(policy.predict(trip({wind: 5})));
    policy.learn({features: trip({wind: 5}), reward});
  }
  const summary = policy.summary();
  assert.equal(summary.updates, 4);
  assert.ok(Math.abs(summary.rewardPerOrder - 3.4 / 4) < 1e-12);
  assert.ok(Math.abs(summary.expectedPerOrder - expected.reduce((a, b) => a + b, 0) / 4) < 1e-12);
  assert.ok(Array.isArray(summary.words));
});

test("weights are described in plain words, strongest first, and an untrained model says so", () => {
  const blank = Object.fromEntries(FEATURES.map(name => [name, 0]));
  assert.deepEqual(describeWeights(blank), []);
  const words = describeWeights({...blank, wind: -0.9, climb: -0.3, slack: 0.5, load: 0.02});
  assert.deepEqual(words, ["avoids strong wind", "wants slack before the deadline", "avoids long climbs"]);
  assert.deepEqual(describeWeights({...blank, slack: -0.4, trip: 0.3}), ["takes tight deadlines", "takes long trips"]);
});

test("the ledger teaches only the vehicle whose delivery closed, and skips visits, orders the user gave and orders without features", () => {
  const store = memory(), policies = new Map(["D1", "D2", "R1"].map(id => [id, make(id, store, 1, "city:Chicago", id[0] === "R" ? "rover" : "drone")]));
  const ledger = createLedger({vehicles: [{id: "D1", kind: "drone"}, {id: "D2", kind: "drone"}, {id: "R1", kind: "rover"}], store: memory(), now: () => 0, place: "city:Chicago"});
  const stop = learnFromLedger(ledger, id => policies.get(id) ?? null);
  const place = name => ({name, x: 0, z: 0});
  const run = (id, vehicle, close, features = trip(), extra = {}) => {
    const visit = close === "arrived" || extra.kind === "visit";
    ledger.record({type: "order", id, kind: visit ? "visit" : "deliver", from: visit ? null : place("A"), to: place("B"), at: 0, due: 100, ...extra});
    ledger.record({type: "assigned", id, vehicle, at: 1, bid: {value: 50, features}});
    if (close === "failed") { ledger.record({type: "failed", id, vehicle, at: 9, reason: "Blocked"}); return; }
    if (close === "arrived") { ledger.record({type: "arrived", id, vehicle, at: 30}); return; }
    ledger.record({type: "pickup", id, vehicle, at: 10});
    ledger.record({type: "delivered", id, vehicle, at: 40, energy: 5});
  };
  run("a", "D1", "delivered");
  run("b", "D1", "failed");
  run("c", "D2", "arrived");
  run("d", "R1", "delivered", null);
  run("g", "D2", "failed", trip(), {kind: "visit"});
  run("h", "D2", "delivered", trip(), {by: "user"});
  run("i", "D2", "failed", trip(), {by: "user"});
  ledger.record({type: "order", id: "e", kind: "deliver", from: null, to: place("C"), at: 0, due: 90});
  ledger.record({type: "failed", id: "e", at: 5, reason: "Nobody free"});
  assert.deepEqual([...policies].map(([id, p]) => [id, p.updates]), [["D1", 2], ["D2", 0], ["R1", 0]]);
  assert.ok(Math.abs(policies.get("D1").summary().rewardPerOrder - (1.5 - 0.1 - 1) / 2) < 1e-12);
  stop();
  run("f", "D1", "delivered");
  assert.equal(policies.get("D1").updates, 2);
});

test("load reads how full the carry is, not how many jobs wait in the queue", () => {
  const at = FEATURES.indexOf("load");
  assert.equal(featureVector("drone", trip({payload: 1, capacity: 2, load: 0}))[at], 0.5);
  assert.equal(featureVector("drone", trip({payload: 1, capacity: 2, load: 3}))[at], 0.5);
  assert.equal(featureVector("drone", trip({payload: 1, capacity: null}))[at], 0);
});

test("a feature that has never been anything but zero never earns a weight or a word", () => {
  const policy = make(), random = seeded(17);
  for (let k = 0; k < 800; k++) {
    const features = trip({wind: 0, slack: null, seconds: 30 + 300 * random(), climb: 80 * random()});
    policy.learn({features, reward: random() < 0.1 ? -1 : 1.5 - 0.3 * features.seconds / 120});
  }
  const weights = policy.weights();
  for (const name of ["wind", "slack", "windTrip"]) assert.equal(weights[name], 0, name);
  assert.ok(policy.summary().words.every(words => !/wind|deadline|slack/.test(words)), policy.summary().words.join("; "));
});
