import test from "node:test";
import assert from "node:assert/strict";
import {createPolicy, featureVector, describeWeights, learnFromLedger, teaches, FEATURES, POLICY} from "../../scripts/policy.js";
import {createLedger} from "../../scripts/ledger.js";
import {bidWeights} from "../../scripts/dispatch.js";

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

test("a policy learns from its own outcomes that windy trips earn less", () => {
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
  assert.equal(policy.score(trip({wind: 8}), baseline), baseline, "the reward model alone never moves a bid");
  assert.ok(policy.summary().words.includes("avoids strong wind"), policy.summary().words.join("; "));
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

test("a learned bid never moves further from the baseline than a fixed share of it, however extreme the machine", () => {
  for (const factor of [40, 1 / 40]) {
    const policy = make(), random = seeded(41);
    for (let k = 0; k < 2000; k++) {
      const features = trip({wind: 9 * random(), climb: 300 * random()});
      policy.learn({features, reward: 1, spent: features.energy * factor, took: features.seconds * factor, complete: true});
    }
    for (let k = 0; k < 500; k++) {
      const baseline = 10 + 2000 * random(), features = trip({wind: 12 * random(), climb: 400 * random(), seconds: 3000 * random()});
      assert.ok(Math.abs(policy.score(features, baseline) - baseline) <= POLICY.maxShare * baseline + 1e-9);
      assert.ok(policy.score(features, baseline) >= policy.lowest(baseline) - 1e-9);
    }
    assert.equal(policy.score(trip(), Infinity), Infinity);
    assert.equal(policy.lowest(100), 100 * (1 - POLICY.maxShare));
  }
  assert.equal(make("D9").lowest(100), 100);
});

test("each vehicle learns its own machine from its own trips: more charge and more time than rated show in its bid and its words", () => {
  const worn = make("D2"), sound = make("D1"), random = seeded(5);
  const truth = f => ({spent: f.energy * 1.3 * (1 + 0.04 * f.wind), took: f.seconds * 1.1});
  for (let k = 0; k < 1500; k++) {
    const features = trip({seconds: 30 + 90 * random(), energy: 3 + 12 * random(), wind: 8 * random(), climb: 40 * random()});
    worn.learn({features, reward: 1, ...truth(features), complete: true});
    sound.learn({features, reward: 1, spent: features.energy, took: features.seconds, complete: true});
  }
  for (let k = 0; k < 100; k++) {
    const features = trip({seconds: 30 + 90 * random(), energy: 3 + 12 * random(), wind: 8 * random(), climb: 40 * random()}), real = truth(features);
    assert.ok(Math.abs(Math.log(worn.predictEnergy(features) / real.spent)) < 0.04, "energy " + worn.predictEnergy(features) + " against " + real.spent);
    assert.ok(Math.abs(Math.log(worn.predictSeconds(features) / real.took)) < 0.03);
    assert.ok(Math.abs(Math.log(sound.predictEnergy(features) / features.energy)) < 0.03);
    const baseline = features.seconds + bidWeights.energy * features.energy;
    const planned = baseline + (worn.predictSeconds(features) - features.seconds) + bidWeights.energy * (worn.predictEnergy(features) - features.energy);
    assert.ok(Math.abs(worn.plan(features, baseline) - Math.min(planned, baseline * (1 + POLICY.maxShare))) < 1e-9);
    assert.ok(worn.plan(features, baseline) > sound.plan(features, baseline));
  }
  const words = worn.summary().words.join("; ");
  assert.match(words, /uses (4\d|5\d)% more charge than rated/);
  assert.match(words, /runs 1\d% slower than rated/);
  assert.match(words, /drains faster in wind/);
  assert.equal(sound.summary().words.some(w => /than rated/.test(w)), false);
});

test("a vehicle's words describe it at its own usual conditions and name an effect only when that input varied across its trips", () => {
  const rover = make("R2", memory(), 7, "city:Chicago", "rover"), sheltered = make("D2"), random = seeded(29);
  for (let k = 0; k < 1500; k++) {
    const flat = trip({seconds: 100 + 400 * random(), energy: 2 + 8 * random(), wind: 7.6, climb: 60 * random()});
    rover.learn({features: flat, reward: 1.4, spent: flat.energy * 1.26, took: flat.seconds * 0.94, complete: true});
    const gusty = trip({seconds: 30 + 90 * random(), energy: 3 + 12 * random(), wind: 8.1 + 0.4 * random(), climb: 40 * random()});
    sheltered.learn({features: gusty, reward: 1.4, spent: gusty.energy * 1.25, took: gusty.seconds * 1.45, complete: true});
  }
  const roverWords = rover.summary().words, droneWords = sheltered.summary().words;
  assert.ok(roverWords.includes("uses 26% more charge than rated"), roverWords.join("; "));
  assert.ok(roverWords.every(w => !/wind/.test(w)), roverWords.join("; "));
  assert.ok(droneWords.includes("runs 45% slower than rated"), droneWords.join("; "));
  assert.ok(droneWords.includes("uses 25% more charge than rated"), droneWords.join("; "));
  assert.ok(droneWords.every(w => !/wind/.test(w)), droneWords.join("; "));
});

test("a drain on climbs is named only for the vehicle whose climbs varied and cost it", () => {
  const climber = make("D3"), random = seeded(31);
  for (let k = 0; k < 1500; k++) {
    const features = trip({seconds: 30 + 90 * random(), energy: 3 + 12 * random(), wind: 2, climb: 60 * random()});
    climber.learn({features, reward: 1.4, spent: features.energy * (1 + features.climb / 60), took: features.seconds, complete: true});
  }
  assert.ok(climber.summary().words.includes("drains faster on climbs"), climber.summary().words.join("; "));
});

test("the machine is learned only from finished trips with real figures, never from failures or missing numbers", () => {
  const policy = make();
  policy.learn({features: trip(), reward: -1, spent: 50, took: 900, complete: false});
  policy.learn({features: trip(), reward: 1, spent: null, took: undefined, complete: true});
  policy.learn({features: trip({energy: 0, seconds: 0}), reward: 1, spent: 4, took: 30, complete: true});
  policy.learn({features: trip(), reward: 1, spent: -3, took: 0, complete: true});
  assert.equal(policy.updates, 4);
  assert.deepEqual(policy.machine(), {energyTrips: 0, timeTrips: 0, energy: [0, 0, 0], seconds: [0, 0, 0], seen: {trips: 0, sum: [0, 0], squares: [0, 0]}});
  assert.equal(policy.score(trip(), 140), 140);
});

test("vehicles never share weights, even in one store, and each persists under its own key per place", () => {
  const store = memory(), d1 = make("D1", store), d2 = make("D2", store);
  const quiet = d2.weights();
  for (let k = 0; k < 50; k++) d1.learn({features: trip({wind: 6}), reward: -1});
  assert.deepEqual(d2.weights(), quiet);
  assert.equal(d2.score(trip({wind: 6}), 150), 150);
  assert.ok(Object.keys(store.values).includes("minimac.policy.v" + POLICY.version + ".city:Chicago.D1"));
  assert.ok(!Object.keys(store.values).includes("minimac.policy.v" + POLICY.version + ".city:Chicago.D2"));
  const again = make("D1", store);
  assert.deepEqual(again.weights(), d1.weights());
  assert.equal(again.updates, 50);
  assert.equal(make("D1", store, 7, "city:Sydney").updates, 0);
});

test("a corrupt or older stored policy is ignored and a throwing store never breaks bidding", () => {
  const key = "minimac.policy.v" + POLICY.version + ".city:Chicago.D1";
  const zeros = Object.fromEntries(FEATURES.map(name => [name, 0])), machine = {energyTrips: 1, timeTrips: 1, energy: [0, 0, 0], seconds: [0, 0, 0], seen: {trips: 1, sum: [0, 0], squares: [0, 0]}};
  const good = {version: POLICY.version, weights: zeros, updates: 2, reward: 1, expected: 1, machine, inputs: {orders: 2, sum: FEATURES.map(() => 0), squares: FEATURES.map(() => 0)}};
  const kept = memory();
  kept.values[key] = JSON.stringify(good);
  assert.equal(make("D1", kept).updates, 2);
  for (const value of ["{bad", "null", JSON.stringify({...good, version: 1}), JSON.stringify({...good, weights: {...zeros, bias: "x"}}), JSON.stringify({...good, weights: {...zeros, bias: 99}}), JSON.stringify({...good, machine: {...machine, energy: [0, "x", 0]}}), JSON.stringify({...good, machine: null}), JSON.stringify({...good, machine: {...machine, seen: {trips: 1, sum: [0], squares: [0, 0]}}}), JSON.stringify({...good, inputs: {orders: -1, sum: [], squares: []}})]) {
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
  const teach = (policy, count) => { for (let k = 0; k < count; k++) { const features = trip({wind: k % 9}); policy.learn({features, reward: POLICY.expected, spent: features.energy * 1.1, took: features.seconds, complete: true}); } };
  const spread = (policy, n = 400) => {
    const bids = Array.from({length: n}, () => policy.score(trip(), 120) - policy.plan(trip(), 120));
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

test("a delivery cancelled before pickup changes no weight, no update count and no machine tally", () => {
  const store = memory(), policy = make("D1", store);
  const ledger = createLedger({vehicles: [{id: "D1", kind: "drone"}], store: memory(), now: () => 0, place: "city:Chicago"});
  learnFromLedger(ledger, id => id === "D1" ? policy : null);
  const place = name => ({name, x: 0, z: 0});
  const learned = () => JSON.stringify([policy.weights(), policy.machine(), policy.updates, policy.summary(), store.values]);
  const before = learned();
  for (const [id, assigned] of [["c", true], ["w", false]]) {
    ledger.record({type: "order", id, kind: "deliver", from: place("A"), to: place("B"), at: 0, due: 100});
    if (assigned) ledger.record({type: "assigned", id, vehicle: "D1", at: 1, bid: {value: 50, features: trip()}});
    assert.equal(ledger.record({type: "cancelled", id, ...(assigned ? {vehicle: "D1"} : {}), at: 5, reason: "Replaced"}).accepted, true);
  }
  assert.equal(learned(), before);
  ledger.record({type: "order", id: "d", kind: "deliver", from: place("A"), to: place("B"), at: 0, due: 100});
  ledger.record({type: "assigned", id: "d", vehicle: "D1", at: 1, bid: {value: 50, features: trip()}});
  ledger.record({type: "pickup", id: "d", vehicle: "D1", at: 10});
  ledger.record({type: "delivered", id: "d", vehicle: "D1", at: 40, energy: 5});
  assert.equal(policy.updates, 1);
});

test("a trip teaches only when it delivered a first offer that was placed automatically, and anything missing or unknown teaches nothing",()=>{
  const trip=(outcome,offer,placed)=>({id:"D1",kind:"drone",outcome,distance:1,energy:1,seconds:1,legs:[],quoted:null,job:{id:"A",kind:"deliver",at:0,due:9,offer,placed}});
  assert.equal(teaches(trip("delivered",1,"auto")),true);
  for(const [outcome,offer,placed] of [["failed",1,"auto"],["released",1,"auto"],[null,1,"auto"],["delivered",2,"auto"],["delivered",null,"auto"],["delivered","1","auto"],["delivered",0,"auto"],
    ["delivered",1,"click"],["delivered",1,"demo"],["delivered",1,null],["delivered",1,"Auto"],["delivered",1,undefined]])
    assert.equal(teaches(trip(outcome,offer,placed)),false,JSON.stringify([outcome,offer,placed]));
  assert.equal(teaches({...trip("delivered",1,"auto"),job:null}),false);
  assert.equal(teaches(null),false);
  assert.equal(teaches(undefined),false);
});
