import test from "node:test";
import assert from "node:assert/strict";
import {createLedger, rewardFor, orderReward, REWARD, browserStore, VERSION} from "../../scripts/ledger.js";

const vehicles = [
  {id: "D1", kind: "drone", air: true, speed: 4.25, payload: 2, range: 900},
  {id: "D2", kind: "drone", air: true, speed: 4.25, payload: 2, range: 900},
  {id: "R1", kind: "rover", air: false, speed: 1.4, payload: 20, range: 400}
];
const memory = () => {
  const values = {};
  return {values, get: key => values[key], set: (key, value) => { values[key] = value; }};
};

test("the ledger's version is exported and names the key its books are read from", () => {
  const asked = [];
  createLedger({vehicles, store: {get: key => { asked.push(key); return null; }, set: () => {}}, now: () => 0, place: "versioned"});
  assert.ok(Number.isInteger(VERSION));
  assert.ok(asked.includes("minimac.ledger.v" + VERSION + ".versioned"), "the ledger read " + asked.join(", "));
});
const make = (store = memory(), place = "city:Chicago") => createLedger({vehicles, store, now: () => 1_800_000_000_000, place});
const where = name => ({name, x: 1, z: 2});

function deliver(ledger, id, vehicle, {at = 0, due = 100, took = 60, distance = 120, energy = 4} = {}) {
  ledger.record({type: "order", id, kind: "deliver", from: where("Lou Malnati's"), to: where("Union Station"), at, due});
  ledger.record({type: "assigned", id, vehicle, at: at + 1, bid: 3});
  ledger.record({type: "pickup", id, vehicle, at: at + 10});
  return ledger.record({type: "delivered", id, vehicle, at: at + took, distance, energy});
}

test("a delivery counts only after its order, assignment and pickup, in that order", () => {
  const ledger = make();
  assert.equal(ledger.record({type: "order", id: "o1", kind: "deliver", from: where("Lou Malnati's"), to: where("Union Station"), at: 0, due: 90}).accepted, true);
  assert.equal(ledger.standings().find(r => r.id === "D1").delivered, 0);
  assert.equal(ledger.record({type: "assigned", id: "o1", vehicle: "D1", at: 2, bid: 1}).accepted, true);
  assert.equal(ledger.orders(5)[0].status, "assigned");
  assert.equal(ledger.record({type: "pickup", id: "o1", vehicle: "D1", at: 9}).accepted, true);
  assert.equal(ledger.orders(5)[0].status, "carrying");
  assert.equal(ledger.record({type: "delivered", id: "o1", vehicle: "D1", at: 70, distance: 150, energy: 5}).accepted, true);
  const row = ledger.standings()[0];
  assert.equal(row.id, "D1");
  assert.equal(row.delivered, 1);
  assert.equal(row.medianSeconds, 70);
  assert.equal(row.onTimeRate, 1);
  assert.equal(row.energyPerDelivery, 5);
  assert.equal(row.distance, 150);
  assert.deepEqual(row.last, {order: "o1", to: where("Union Station"), at: 1_800_000_000_000});
  assert.deepEqual(ledger.orders(1)[0], {id: "o1", kind: "deliver", from: where("Lou Malnati's"), to: where("Union Station"), placedAt: 1_800_000_000_000, vehicle: "D1", status: "delivered", seconds: 70, reason: null, tier: null});
});

test("out-of-order, repeated or mismatched events change nothing and are reported", () => {
  const ledger = make();
  const state = () => JSON.stringify([ledger.standings(), ledger.orders(10), ledger.totals()]);
  let refused = 0;
  const refuse = (event, reason) => {
    const before = state();
    const result = ledger.record(event);
    assert.equal(result.accepted, false, JSON.stringify(event));
    assert.match(result.reason, reason);
    assert.equal(state(), before);
    refused += 1;
  };
  refuse({type: "delivered", id: "ghost", vehicle: "D1", at: 5, distance: 1, energy: 1}, /unknown order/i);
  refuse({type: "assigned", id: "ghost", vehicle: "D1", at: 5}, /unknown order/i);
  ledger.record({type: "order", id: "o1", kind: "deliver", from: null, to: where("Union Station"), at: 0, due: 90});
  refuse({type: "order", id: "o1", kind: "deliver", from: null, to: where("Elsewhere"), at: 1, due: 9}, /already/i);
  refuse({type: "pickup", id: "o1", vehicle: "D1", at: 3}, /not assigned/i);
  refuse({type: "delivered", id: "o1", vehicle: "D1", at: 4, distance: 1, energy: 1}, /not assigned/i);
  refuse({type: "assigned", id: "o1", vehicle: "Z9", at: 4}, /unknown vehicle/i);
  refuse({type: "launch", id: "o1", vehicle: "D1", at: 4}, /unknown event/i);
  ledger.record({type: "assigned", id: "o1", vehicle: "D1", at: 2});
  refuse({type: "assigned", id: "o1", vehicle: "D1", at: 3}, /already assigned/i);
  refuse({type: "pickup", id: "o1", vehicle: "D2", at: 3}, /assigned to D1/i);
  refuse({type: "delivered", id: "o1", vehicle: "D1", at: 4, distance: 1, energy: 1}, /not picked up/i);
  ledger.record({type: "pickup", id: "o1", vehicle: "D1", at: 5});
  refuse({type: "pickup", id: "o1", vehicle: "D1", at: 6}, /already picked up/i);
  refuse({type: "assigned", id: "o1", vehicle: "D2", at: 6}, /already picked up/i);
  refuse({type: "delivered", id: "o1", vehicle: "D2", at: 6, distance: 1, energy: 1}, /assigned to D1/i);
  ledger.record({type: "delivered", id: "o1", vehicle: "D1", at: 40, distance: 10, energy: 2});
  refuse({type: "delivered", id: "o1", vehicle: "D1", at: 41, distance: 10, energy: 2}, /already delivered/i);
  refuse({type: "failed", id: "o1", vehicle: "D1", at: 42, reason: "Late"}, /already delivered/i);
  assert.equal(ledger.rejected().length, refused);
  assert.match(ledger.rejected()[0].reason, /unknown order/i);
  assert.equal(ledger.totals().delivered, 1);
});

test("events without a finite world time are refused so a bad clock never poisons stored tallies", () => {
  const store = memory(), ledger = make(store);
  assert.match(ledger.record({type: "order", id: "o1", kind: "deliver", from: null, to: where("Union Station"), at: NaN, due: 9}).reason, /world time/i);
  ledger.record({type: "order", id: "o1", kind: "deliver", from: null, to: where("Union Station"), at: 0, due: 90});
  ledger.record({type: "assigned", id: "o1", vehicle: "D1", at: 1});
  ledger.record({type: "pickup", id: "o1", vehicle: "D1", at: 2});
  assert.match(ledger.record({type: "delivered", id: "o1", vehicle: "D1", at: undefined, distance: 1, energy: 1}).reason, /world time/i);
  assert.equal(ledger.record({type: "delivered", id: "o1", vehicle: "D1", at: 30, distance: 1, energy: 1}).accepted, true);
  assert.equal(make(store).totals().delivered, 1);
});

test("an order can be handed to another vehicle before pickup", () => {
  const ledger = make();
  ledger.record({type: "order", id: "o1", kind: "deliver", from: null, to: where("Union Station"), at: 0, due: null});
  ledger.record({type: "assigned", id: "o1", vehicle: "D1", at: 1});
  assert.equal(ledger.record({type: "assigned", id: "o1", vehicle: "R1", at: 2}).accepted, true);
  assert.equal(ledger.record({type: "pickup", id: "o1", vehicle: "D1", at: 3}).accepted, false);
  assert.equal(ledger.record({type: "pickup", id: "o1", vehicle: "R1", at: 3}).accepted, true);
  assert.equal(ledger.standings().find(r => r.id === "R1").active, 1);
  assert.equal(ledger.standings().find(r => r.id === "D1").active, 0);
});

test("reward is a function of the vehicle's own deliveries, punctuality, energy and failures", () => {
  assert.deepEqual(REWARD, {delivered: 1, onTime: 0.5, failed: -1, energy: -0.02});
  assert.equal(rewardFor({delivered: 4, onTime: 3, failed: 1, energy: 20}), 4 + 1.5 - 1 - 0.4);
  const quiet = make(), busy = make();
  deliver(quiet, "a", "D1", {took: 50, energy: 4});
  deliver(busy, "a", "D1", {took: 50, energy: 4});
  deliver(busy, "b", "D2", {took: 500, energy: 40});
  busy.record({type: "order", id: "c", kind: "deliver", from: null, to: where("Union Station"), at: 0, due: 10});
  busy.record({type: "assigned", id: "c", vehicle: "R1", at: 1});
  busy.record({type: "failed", id: "c", vehicle: "R1", at: 2, reason: "Blocked street"});
  const d1 = ledger => ledger.standings().find(r => r.id === "D1").reward;
  assert.equal(d1(quiet), d1(busy));
  assert.equal(d1(quiet), 1 + 0.5 - 0.08);
  assert.equal(busy.standings().find(r => r.id === "D2").reward, 1 - 0.8);
  assert.equal(busy.standings().find(r => r.id === "R1").reward, -1);
});

test("standings rank by deliveries then by the faster median and keep the read shape", () => {
  const ledger = make();
  deliver(ledger, "a", "D2", {took: 80});
  deliver(ledger, "b", "R1", {took: 50});
  deliver(ledger, "c", "D2", {took: 120, due: 100});
  const rows = ledger.standings();
  assert.deepEqual(rows.map(r => r.id), ["D2", "R1", "D1"]);
  assert.deepEqual(Object.keys(rows[0]).sort(), ["active", "delivered", "distance", "energyPerDelivery", "failed", "id", "kind", "last", "medianSeconds", "onTimeRate", "reward", "streak", "visited"]);
  assert.equal(rows[0].medianSeconds, 100);
  assert.equal(rows[0].onTimeRate, 0.5);
  assert.equal(rows[2].medianSeconds, null);
  assert.equal(rows[2].onTimeRate, null);
  assert.equal(rows[2].energyPerDelivery, null);
  assert.equal(rows[2].last, null);
});

test("a failure ends the vehicle's streak and is counted against it", () => {
  const ledger = make();
  deliver(ledger, "a", "D1");
  deliver(ledger, "b", "D1");
  assert.equal(ledger.standings()[0].streak, 2);
  ledger.record({type: "order", id: "c", kind: "deliver", from: null, to: where("Union Station"), at: 0, due: 10});
  ledger.record({type: "assigned", id: "c", vehicle: "D1", at: 1});
  assert.equal(ledger.record({type: "failed", id: "c", vehicle: "D1", at: 2, reason: "Low charge"}).accepted, true);
  const row = ledger.standings()[0];
  assert.equal(row.failed, 1);
  assert.equal(row.streak, 0);
  assert.deepEqual(ledger.orders(1)[0].reason, "Low charge");
});

test("orders come newest first and the limit holds", () => {
  const ledger = make();
  for (const id of ["a", "b", "c"]) ledger.record({type: "order", id, kind: "deliver", from: null, to: where(id), at: 0, due: null});
  assert.deepEqual(ledger.orders(2).map(o => o.id), ["c", "b"]);
  assert.equal(ledger.orders(2)[0].status, "waiting");
  assert.equal(ledger.totals().open, 3);
});

function visit(ledger, id, vehicle, {kind = "visit", at = 0, took = 45} = {}) {
  ledger.record({type: "order", id, kind, from: null, to: where("333 South Wabash Avenue"), at, due: null});
  ledger.record({type: "assigned", id, vehicle, at: at + 1});
  return ledger.record({type: "arrived", id, vehicle, at: at + took, distance: 80, energy: 3});
}

test("a visit or survey closes as arrived after its assignment and never counts as a delivery", () => {
  const ledger = make();
  assert.equal(visit(ledger, "v1", "D1").accepted, true);
  assert.equal(visit(ledger, "s1", "D2", {kind: "survey"}).accepted, true);
  const [survey, place] = ledger.orders();
  assert.deepEqual([place.status, place.vehicle, place.seconds], ["arrived", "D1", 45]);
  assert.equal(survey.status, "arrived");
  const totals = ledger.totals();
  assert.deepEqual([totals.delivered, totals.visited, totals.failed, totals.open], [0, 2, 0, 0]);
  assert.equal(totals.byKind.drone.visited, 2);
  const d1 = ledger.standings().find(r => r.id === "D1");
  assert.deepEqual([d1.delivered, d1.visited, d1.reward, d1.energyPerDelivery, d1.active], [0, 1, 0, null, 0]);
});

test("arrival is refused for deliveries, before assignment, from another vehicle or twice", () => {
  const ledger = make(), before = () => JSON.stringify([ledger.orders(), ledger.totals(), ledger.standings()]);
  ledger.record({type: "order", id: "p", kind: "deliver", from: where("Lou Malnati's"), to: where("Union Station"), at: 0, due: 90});
  ledger.record({type: "assigned", id: "p", vehicle: "D1", at: 1});
  let snapshot = before();
  assert.match(ledger.record({type: "arrived", id: "p", vehicle: "D1", at: 5}).reason, /not a visit/);
  ledger.record({type: "order", id: "v", kind: "visit", from: null, to: where("Willis Tower"), at: 0, due: null});
  snapshot = before();
  assert.match(ledger.record({type: "arrived", id: "v", vehicle: "D1", at: 5}).reason, /not assigned/);
  assert.equal(before(), snapshot);
  ledger.record({type: "assigned", id: "v", vehicle: "D1", at: 6});
  snapshot = before();
  assert.match(ledger.record({type: "arrived", id: "v", vehicle: "D2", at: 7}).reason, /assigned to D1/);
  assert.match(ledger.record({type: "pickup", id: "v", vehicle: "D1", at: 7}).reason, /nothing to pick up/);
  assert.equal(before(), snapshot);
  assert.equal(ledger.record({type: "arrived", id: "v", vehicle: "D1", at: 9}).accepted, true);
  snapshot = before();
  assert.match(ledger.record({type: "arrived", id: "v", vehicle: "D1", at: 10}).reason, /already arrived/);
  assert.match(ledger.record({type: "failed", id: "v", vehicle: "D1", at: 10}).reason, /already arrived/);
  assert.equal(before(), snapshot);
});

test("visits survive a reload and older stored tallies without a visit count still load", () => {
  const store = memory();
  visit(make(store), "v1", "R1");
  deliver(make(store), "a", "D1");
  assert.equal(make(store).totals().visited, 1);
  const key = Object.keys(store.values)[0], saved = JSON.parse(store.values[key]);
  for (const tally of Object.values(saved.vehicles)) delete tally.visited;
  store.values[key] = JSON.stringify(saved);
  const older = make(store).totals();
  assert.deepEqual([older.delivered, older.visited], [1, 0]);
});

test("each closed order is reported once with its own reward and the features it was won with", () => {
  const ledger = make(), closed = [];
  const stop = ledger.onClose(order => closed.push(order));
  const features = {seconds: 120, energy: 5, climb: 3, wind: 1, load: 0, payload: 1, capacity: 2, charge: 70, slack: 40};
  ledger.record({type: "order", id: "a", kind: "deliver", from: where("Lou Malnati's"), to: where("Union Station"), at: 0, due: 100});
  ledger.record({type: "assigned", id: "a", vehicle: "D1", at: 1, bid: {value: 180.5, features}});
  features.seconds = 999;
  ledger.record({type: "pickup", id: "a", vehicle: "D1", at: 10});
  ledger.record({type: "delivered", id: "a", vehicle: "D1", at: 60, distance: 100, energy: 5});
  ledger.record({type: "delivered", id: "a", vehicle: "D1", at: 61, distance: 100, energy: 5});
  deliver(ledger, "late", "D2", {due: 30, took: 80, energy: 10});
  ledger.record({type: "order", id: "f", kind: "deliver", from: null, to: where("Navy Pier"), at: 0, due: 90});
  ledger.record({type: "assigned", id: "f", vehicle: "R1", at: 2, bid: {value: 400, features: "fast"}});
  ledger.record({type: "failed", id: "f", vehicle: "R1", at: 9, reason: "Blocked"});
  visit(ledger, "v", "D1");
  ledger.record({type: "order", id: "u", kind: "deliver", from: where("A"), to: where("B"), at: 0, due: 100, by: "user"});
  ledger.record({type: "failed", id: "u", at: 3, reason: "Cancelled"});
  assert.equal(closed.at(-1).by, "user");
  stop();
  deliver(ledger, "after", "D1");
  assert.deepEqual(closed.map(o => [o.id, o.vehicle, o.status]), [["a", "D1", "delivered"], ["late", "D2", "delivered"], ["f", "R1", "failed"], ["v", "D1", "arrived"], ["u", null, "failed"]]);
  assert.deepEqual(closed[0].features, {...features, seconds: 120});
  assert.equal(closed[2].features, null);
  assert.equal(closed[0].reward, REWARD.delivered + REWARD.onTime + REWARD.energy * 5);
  assert.equal(closed[1].reward, REWARD.delivered + REWARD.energy * 10);
  assert.equal(closed[2].reward, REWARD.failed);
  assert.equal(closed[3].reward, 0);
  assert.equal(closed[1].features, null);
  assert.equal(closed[0].by, null);
  assert.deepEqual([closed[0].spent, closed[0].took], [5, 59]);
  assert.deepEqual([closed[2].spent, closed[2].took], [null, 7]);
  assert.equal(closed[3].spent, 3);
  const d1 = closed.filter(o => o.vehicle === "D1").reduce((sum, o) => sum + o.reward, 0);
  assert.ok(Math.abs(d1 - (orderReward({status: "delivered", onTime: true, energy: 5}) + orderReward({status: "arrived", energy: 3}))) < 1e-12);
});

test("the rewards reported per closed order add up to each vehicle's standing reward", () => {
  const ledger = make(), sums = new Map(), random = seeded(23);
  ledger.onClose(order => { if (order.vehicle) sums.set(order.vehicle, (sums.get(order.vehicle) ?? 0) + order.reward); });
  for (let k = 0; k < 60; k++) {
    const vehicle = ["D1", "D2", "R1"][Math.floor(random() * 3)], id = "o" + k, roll = random();
    if (roll < 0.6) deliver(ledger, id, vehicle, {due: random() < 0.2 ? null : 40 + 80 * random(), took: 20 + 100 * random(), energy: 10 * random()});
    else if (roll < 0.8) visit(ledger, id, vehicle);
    else {
      ledger.record({type: "order", id, kind: "deliver", from: null, to: where("Navy Pier"), at: 0, due: 90});
      ledger.record({type: "assigned", id, vehicle, at: 1});
      ledger.record({type: "failed", id, vehicle, at: 5, reason: "Blocked"});
    }
  }
  for (const row of ledger.standings()) assert.ok(Math.abs(row.reward - (sums.get(row.id) ?? 0)) < 1e-9, row.id + " " + row.reward + " against " + sums.get(row.id));
});

function seeded(seed) {
  let t = seed >>> 0;
  return () => { t = (t + 0x6D2B79F5) >>> 0; let r = Math.imul(t ^ t >>> 15, 1 | t); r ^= r + Math.imul(r ^ r >>> 7, 61 | r); return ((r ^ r >>> 14) >>> 0) / 4294967296; };
}

test("a machine that joins later is enrolled once, counts like the others and shows in standings and totals", () => {
  const store = memory(), ledger = make(store), heard = [];
  ledger.subscribe(() => heard.push("change"));
  assert.equal(ledger.record({type: "order", id: "x", kind: "deliver", from: where("A"), to: where("B"), at: 0}).accepted, true);
  assert.equal(ledger.record({type: "assigned", id: "x", vehicle: "R2", at: 1}).accepted, false);
  assert.deepEqual(ledger.enrol({id: "R2", kind: "rover"}), {accepted: true});
  assert.deepEqual(ledger.enrol({id: "R2", kind: "rover"}), {accepted: true});
  assert.equal(ledger.standings().filter(r => r.id === "R2").length, 1);
  deliver(ledger, "r2a", "R2");
  const row = ledger.standings().find(r => r.id === "R2");
  assert.equal(row.kind, "rover");
  assert.equal(row.delivered, 1);
  assert.equal(ledger.totals().byKind.rover.delivered, 1);
  assert.ok(heard.length > 0);
});

test("enrolling refuses a clash of kind or a malformed machine and changes nothing", () => {
  const ledger = make();
  const before = JSON.stringify(ledger.standings());
  assert.equal(ledger.enrol({id: "D1", kind: "rover"}).accepted, false);
  assert.match(ledger.enrol({id: "D1", kind: "rover"}).reason, /D1 is a drone/);
  assert.equal(ledger.enrol({id: "", kind: "rover"}).accepted, false);
  assert.equal(ledger.enrol({id: "R5"}).accepted, false);
  assert.equal(ledger.enrol(null).accepted, false);
  assert.equal(JSON.stringify(ledger.standings()), before);
  assert.deepEqual(ledger.enrol({id: "D1", kind: "drone"}), {accepted: true});
});

test("a machine enrolled after a reload gets its stored tally back, even after other saves in between", () => {
  const store = memory(), first = make(store);
  first.enrol({id: "R2", kind: "rover"});
  deliver(first, "r2a", "R2");
  deliver(first, "r2b", "R2", {due: 10, took: 60});
  const second = make(store);
  deliver(second, "d1a", "D1");
  const third = make(store);
  assert.equal(third.standings().some(r => r.id === "R2"), false);
  third.enrol({id: "R2", kind: "rover"});
  const row = third.standings().find(r => r.id === "R2");
  assert.deepEqual([row.delivered, row.onTimeRate], [2, 0.5]);
  assert.equal(third.standings().find(r => r.id === "D1").delivered, 1);
});

test("totals always equal the sum of the rows, whatever arrives", () => {
  const random = seeded(7), ledger = make(), types = ["order", "assigned", "pickup", "delivered", "failed", "arrived"], ids = ["D1", "D2", "R1", "Z9"], kinds = ["deliver", "visit", "survey"];
  for (let k = 0; k < 3000; k++) {
    const type = types[Math.floor(random() * types.length)], id = "o" + Math.floor(random() * 60), vehicle = ids[Math.floor(random() * ids.length)];
    ledger.record({type, id, kind: kinds[Math.floor(random() * kinds.length)], vehicle, from: null, to: where(id), at: k, due: k + 50 * random(), distance: 10, energy: 1, reason: "test"});
    if (k % 250) continue;
    const rows = ledger.standings(), totals = ledger.totals();
    assert.equal(totals.delivered, rows.reduce((s, r) => s + r.delivered, 0));
    assert.equal(totals.failed, rows.reduce((s, r) => s + r.failed, 0));
    assert.equal(totals.visited, rows.reduce((s, r) => s + r.visited, 0));
    for (const [kind, sum] of Object.entries(totals.byKind)) {
      assert.equal(sum.delivered, rows.filter(r => r.kind === kind).reduce((s, r) => s + r.delivered, 0));
      assert.equal(sum.failed, rows.filter(r => r.kind === kind).reduce((s, r) => s + r.failed, 0));
    }
  }
  assert.ok(ledger.totals().delivered > 0 && ledger.totals().visited > 0);
});

test("tallies survive a reload for the same place and stay apart from other places", () => {
  const store = memory();
  const first = make(store);
  deliver(first, "a", "D1", {took: 40});
  deliver(first, "b", "R1", {took: 90});
  const again = make(store);
  assert.deepEqual(again.standings(), first.standings());
  assert.equal(again.totals().delivered, 2);
  assert.equal(make(store, "city:Sydney").totals().delivered, 0);
});

test("a corrupt, older or unreadable stored value is ignored without throwing", () => {
  const key = Object.keys((() => { const store = memory(); deliver(make(store), "a", "D1"); return store.values; })())[0];
  for (const value of ["{not json", "null", "42", JSON.stringify({version: 0, vehicles: {D1: {delivered: 5}}}), JSON.stringify({version: 1, vehicles: {D1: {delivered: "many"}}}), {version: 1, vehicles: null}]) {
    const store = memory();
    store.values[key] = value;
    const ledger = make(store);
    assert.equal(ledger.totals().delivered, 0, String(value));
  }
  const broken = {get: () => { throw new Error("denied"); }, set: () => { throw new Error("full"); }};
  const ledger = createLedger({vehicles, store: broken, now: () => 0, place: "x"});
  assert.equal(deliver(ledger, "a", "D1").accepted, true);
  assert.equal(ledger.totals().delivered, 1);
});

test("subscribers hear accepted events only and can stop listening", () => {
  const ledger = make();
  let heard = 0;
  const stop = ledger.subscribe(() => { heard += 1; });
  deliver(ledger, "a", "D1");
  assert.equal(heard, 4);
  ledger.record({type: "pickup", id: "a", vehicle: "D1", at: 1});
  assert.equal(heard, 4);
  stop();
  deliver(ledger, "b", "D1");
  assert.equal(heard, 4);
});

test("the browser store reads and writes strings and survives a storage that throws", () => {
  const values = new Map();
  const store = browserStore({getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, v)});
  store.set("k", "v");
  assert.equal(store.get("k"), "v");
  const denied = browserStore({getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); }});
  assert.equal(denied.get("k"), null);
  assert.doesNotThrow(() => denied.set("k", "v"));
  assert.equal(browserStore(undefined).get("k"), null);
});

function click(ledger, id, vehicle, at = 0) {
  ledger.record({type: "order", id, kind: "visit", from: null, to: where("Millennium Park"), at, due: null, by: "user"});
  if (vehicle) ledger.record({type: "assigned", id, vehicle, at: at + 1});
}

test("a replaced click closes as cancelled from waiting or assigned, with no reward and no change to any tally", () => {
  const ledger = make(), closed = [];
  ledger.onClose(order => closed.push(order));
  deliver(ledger, "d", "D1");
  const state = () => JSON.stringify([ledger.standings(), ledger.totals()]);
  const before = state();
  click(ledger, "w", null, 5);
  click(ledger, "a", "D2", 6);
  assert.equal(ledger.record({type: "cancelled", id: "w", at: 8, reason: "Replaced by a later click"}).accepted, true);
  assert.equal(ledger.record({type: "cancelled", id: "a", vehicle: "D2", at: 9, reason: "Replaced by a later click"}).accepted, true);
  assert.equal(state(), before);
  assert.deepEqual(ledger.orders(2).map(o => [o.id, o.status, o.vehicle, o.reason]), [["a", "cancelled", "D2", "Replaced by a later click"], ["w", "cancelled", null, "Replaced by a later click"]]);
  assert.deepEqual(closed.slice(1).map(o => [o.id, o.status, o.vehicle, o.reward]), [["w", "cancelled", null, 0], ["a", "cancelled", "D2", 0]]);
});

test("a cancelled order takes no further event and is reported closed only once", () => {
  const ledger = make(), closed = [];
  ledger.onClose(order => closed.push(order.id + " " + order.status));
  click(ledger, "a", "D2");
  ledger.record({type: "cancelled", id: "a", vehicle: "D2", at: 3});
  const state = JSON.stringify([ledger.standings(), ledger.orders(5), ledger.totals()]);
  for (const event of [
    {type: "cancelled", id: "a", vehicle: "D2", at: 4},
    {type: "arrived", id: "a", vehicle: "D2", at: 5},
    {type: "assigned", id: "a", vehicle: "D1", at: 5},
    {type: "failed", id: "a", vehicle: "D2", at: 5, reason: "Blocked"},
    {type: "pickup", id: "a", vehicle: "D2", at: 5}
  ]) {
    const result = ledger.record(event);
    assert.equal(result.accepted, false, event.type);
    assert.match(result.reason, /already cancelled/, event.type);
  }
  assert.equal(JSON.stringify([ledger.standings(), ledger.orders(5), ledger.totals()]), state);
  assert.deepEqual(closed, ["a cancelled"]);
});

test("cancelling is refused once the parcel is picked up, or from a machine that does not hold the order", () => {
  const ledger = make();
  ledger.record({type: "order", id: "p", kind: "deliver", from: where("Lou Malnati's"), to: where("Union Station"), at: 0, due: 100});
  ledger.record({type: "assigned", id: "p", vehicle: "D1", at: 1});
  ledger.record({type: "pickup", id: "p", vehicle: "D1", at: 10});
  const carried = ledger.record({type: "cancelled", id: "p", vehicle: "D1", at: 11});
  assert.equal(carried.accepted, false);
  assert.match(carried.reason, /already picked up/);
  assert.equal(ledger.orders(1)[0].status, "carrying");
  click(ledger, "a", "D1");
  assert.match(ledger.record({type: "cancelled", id: "a", vehicle: "D2", at: 3}).reason, /assigned to D1/);
  click(ledger, "w", null);
  assert.match(ledger.record({type: "cancelled", id: "w", vehicle: "D1", at: 3}).reason, /not assigned/);
  assert.match(ledger.record({type: "cancelled", id: "a", at: 3}).reason, /assigned to D1/);
  assert.deepEqual(ledger.orders(3).map(o => o.status), ["waiting", "assigned", "carrying"]);
});

test("a ledger saved with a cancelled order loads back the same", () => {
  const store = memory(), first = make(store);
  deliver(first, "d", "D1");
  visit(first, "v", "R1");
  click(first, "c", "D2");
  assert.equal(first.record({type: "cancelled", id: "c", vehicle: "D2", at: 4}).accepted, true);
  first.record({type: "order", id: "f", kind: "deliver", from: null, to: where("Navy Pier"), at: 0, due: 90});
  first.record({type: "assigned", id: "f", vehicle: "D2", at: 1});
  first.record({type: "failed", id: "f", vehicle: "D2", at: 5, reason: "Blocked"});
  const again = make(store);
  assert.deepEqual(again.standings(), first.standings());
  assert.deepEqual(again.totals(), first.totals());
  assert.deepEqual(again.standings().map(r => [r.id, r.delivered, r.failed, r.visited]), [["D1", 1, 0, 0], ["D2", 0, 1, 0], ["R1", 0, 0, 1]]);
});

test("an order given back before pickup returns to waiting, may be assigned again even to the same machine, and only its holder can give it back",()=>{
  const ledger=createLedger({vehicles:[{id:"D1",kind:"drone"},{id:"R1",kind:"rover"}],store:{get:()=>null,set:()=>{}},now:()=>0});
  const record=event=>ledger.record({at:1,...event});
  record({type:"order",id:"A",kind:"deliver",to:{name:"x",x:0,z:0}});
  assert.deepEqual(record({type:"released",id:"A",vehicle:"D1",reason:"had to charge"}),{accepted:false,reason:"Order A is not assigned"});
  record({type:"assigned",id:"A",vehicle:"D1"});
  assert.deepEqual(record({type:"released",id:"A",vehicle:"R1",reason:"had to charge"}),{accepted:false,reason:"Order A is assigned to D1"});
  assert.deepEqual(record({type:"released",id:"A",vehicle:"D1",reason:"had to charge"}),{accepted:true});
  assert.equal(ledger.orders(1)[0].status,"waiting");
  assert.equal(ledger.orders(1)[0].vehicle,null);
  assert.equal(ledger.standings().find(row=>row.id==="D1").active,0);
  assert.deepEqual(record({type:"assigned",id:"A",vehicle:"D1"}),{accepted:true});
  record({type:"pickup",id:"A",vehicle:"D1"});
  assert.deepEqual(record({type:"released",id:"A",vehicle:"D1",reason:"had to charge"}),{accepted:false,reason:"Order A is already picked up"});
  assert.deepEqual(ledger.totals().failed,0);
});

test("tallies stored by an earlier ledger version are not loaded, and the ledger says the count began again once, only when the old count held a delivery, failure or visit",()=>{
  const store=memory();
  deliver(make(store),"a","D1");
  const [key]=Object.keys(store.values),saved=JSON.parse(store.values[key]);
  delete store.values[key];
  store.values[key.replace(/\.v\d+\./,".v1.")]=JSON.stringify({...saved,version:1});
  const first=make(store);
  assert.equal(first.restarted,true);
  assert.equal(first.totals().delivered,0);
  assert.equal(make(store).restarted,false);
  assert.equal(make(memory()).restarted,false);
  const idle=memory();
  idle.values[key.replace(/\.v\d+\./,".v1.")]=JSON.stringify({version:1,vehicles:{D1:{...saved.vehicles.D1,delivered:0,failed:0,visited:0}}});
  assert.equal(make(idle).restarted,false);
});
