import test from "node:test";
import assert from "node:assert/strict";
import {createLedger, rewardFor, REWARD, browserStore} from "../../scripts/ledger.js";

const vehicles = [
  {id: "D1", kind: "drone", air: true, speed: 4.25, payload: 2, range: 900},
  {id: "D2", kind: "drone", air: true, speed: 4.25, payload: 2, range: 900},
  {id: "R1", kind: "rover", air: false, speed: 1.4, payload: 20, range: 400}
];
const memory = () => {
  const values = {};
  return {values, get: key => values[key], set: (key, value) => { values[key] = value; }};
};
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
  assert.deepEqual(ledger.orders(1)[0], {id: "o1", kind: "deliver", from: where("Lou Malnati's"), to: where("Union Station"), placedAt: 1_800_000_000_000, vehicle: "D1", status: "delivered", seconds: 70, reason: null});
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

function seeded(seed) {
  let t = seed >>> 0;
  return () => { t = (t + 0x6D2B79F5) >>> 0; let r = Math.imul(t ^ t >>> 15, 1 | t); r ^= r + Math.imul(r ^ r >>> 7, 61 | r); return ((r ^ r >>> 14) >>> 0) / 4294967296; };
}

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
