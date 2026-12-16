import test from "node:test";
import assert from "node:assert/strict";
import {simulate, policiesFor, compare, traitsFor, FLEET, TRAITS, TRAIT_SEED} from "../../scripts/policy_sim.js";

test("the dispatch simulation is seeded: the same seed repeats exactly and another seed differs", () => {
  assert.deepEqual(simulate({seed: 41}), simulate({seed: 41}));
  assert.notDeepEqual(simulate({seed: 41}), simulate({seed: 42}));
  const run = simulate({seed: 41});
  assert.ok(run.orders > 100 && run.onTimeRate > 0 && run.failRate < 1);
});

test("untrained twins dispatch exactly as the fixed baseline on every seed", () => {
  for (const seed of [3, 17, 101]) assert.deepEqual(simulate({seed, policies: policiesFor(seed)}), simulate({seed}));
});

test("learning runs on its own seeds, is judged on held-out ones and reports the spread for every fleet", () => {
  const train = [1, 2], held = [201, 202, 203];
  const result = compare({train, second: [3], test: held});
  for (const name of ["baseline", "untrained", "fresh", "warm"]) {
    const row = result.summary[name];
    for (const measure of ["rewardPerOrder", "onTimeRate", "failRate", "paired"]) assert.ok(Number.isFinite(row[measure].mean) && Number.isFinite(row[measure].sd), name + " " + measure);
  }
  assert.equal(result.summary.untrained.paired.mean, 0);
  assert.equal(result.summary.untrained.paired.sd, 0);
  assert.ok(FLEET.every(v => result.updates[v.id] > 0));
  assert.notDeepEqual(result.trainedWeights.D1, result.trainedWeights.D2);
  assert.ok(Object.values(result.trainedWeights).every(weights => Object.values(weights).some(value => value !== 0)));
});

test("hidden traits are seeded per fleet, stay inside their declared ranges and never reach the bids", () => {
  assert.deepEqual(traitsFor(TRAIT_SEED), TRAITS);
  assert.notDeepEqual(traitsFor(TRAIT_SEED + 1), TRAITS);
  for (const {id, kind} of FLEET) {
    const t = TRAITS[id];
    assert.ok(t.health >= 0.75 && t.health <= 1 && t.perDistance >= 0.85 && t.perDistance <= 1.15 && t.perClimb >= 0.85 && t.perClimb <= 1.15, id);
    assert.ok(kind === "drone" ? t.wind >= 0.8 && t.wind <= 1.5 && t.speed === 1 : t.speed >= 0.9 && t.speed <= 1.1 && t.wind === 1, id);
  }
  const worn = simulate({seed: 5}), sound = simulate({seed: 5, traits: null});
  assert.equal(worn.orders, sound.orders);
  assert.notDeepEqual(worn, sound);
});
