import test from "node:test";
import assert from "node:assert/strict";
import {simulate, policiesFor, compare, FLEET} from "../../scripts/policy_sim.js";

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
  const result = compare({train, test: held});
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

test("a drone that is frail in wind learns, from its own outcomes only, to price wind higher than its twin does", () => {
  const fleet = policiesFor(0);
  for (let seed = 1; seed <= 20; seed++) simulate({seed, policies: fleet, learn: true});
  const windPrice = id => {
    const w = fleet[id].weights();
    return w.wind + w.windTrip;
  };
  for (const twin of ["D1", "D3", "D4"]) {
    assert.ok(windPrice("D2") < windPrice(twin), "D2 " + windPrice("D2").toFixed(3) + " against " + twin + " " + windPrice(twin).toFixed(3));
    assert.ok(fleet.D2.updates < fleet[twin].updates, "the frail drone ends up flying fewer orders than " + twin);
  }
});
