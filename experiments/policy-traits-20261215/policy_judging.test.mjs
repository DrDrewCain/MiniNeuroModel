import test from "node:test";
import assert from "node:assert/strict";
import {compare, calibrate, machineSpread, seeds, FLEET, TRAIT_SEED} from "../../scripts/policy_sim.js";

const TRAIN = seeds(1, 20), SECOND = seeds(21, 20), JUDGE = seeds(9101, 30);

test("the simulation matches the page before anything is judged: trips about 70 s and deliveries that almost never fail", () => {
  const {medianTrip, failRate} = calibrate(TRAIN);
  assert.ok(medianTrip >= 60 && medianTrip <= 80, "median trip " + medianTrip);
  assert.ok(failRate < 0.03, "failures " + failRate);
});

test("judged once on thirty unseen order seeds, fleet " + TRAIT_SEED + ": machines that learn their own wear beat the nominal bid, know their own energy and differ by vehicle", () => {
  const result = compare({train: TRAIN, second: SECOND, test: JUDGE});
  const gain = result.summary.warm.paired, error = gain.sd / Math.sqrt(JUDGE.length);
  assert.ok(gain.mean > 2 * error, "paired gain " + gain.mean.toFixed(4) + " against twice its standard error " + (2 * error).toFixed(4));
  for (const {id} of FLEET) {
    const energy = result.energy[id];
    assert.ok(energy && energy.trips >= 10, id + " delivered " + (energy?.trips ?? 0) + " times on the judging seeds");
    assert.ok(energy.predicted < energy.nominal, id + " predicted energy off by " + energy.predicted.toFixed(4) + " against nominal " + energy.nominal.toFixed(4));
  }
  for (const [kind, {sameVehicle, otherVehicle}] of Object.entries(machineSpread(result.machines))) {
    assert.ok(otherVehicle > sameVehicle, kind + ": other vehicles " + otherVehicle.toFixed(4) + " against the same vehicle retrained " + sameVehicle.toFixed(4));
  }
});
