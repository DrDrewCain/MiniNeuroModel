import test from "node:test";
import assert from "node:assert/strict";
import {duration, placeName, vehicleLabel, filtersFor, ranking, totalsLine, deliveryFeed, decisionFeed, onTheWay, vehicleRecord, modelSummary, countNote, createObservatory} from "../../scripts/observatory.js";
import {readFileSync} from "node:fs";
import {withFakeDom} from "./fake_dom.mjs";
import {createLedger} from "../../scripts/ledger.js";

const place = (name, x = 0, z = 0) => ({name, x, z});
const standing = (id, kind, delivered, medianSeconds, extra = {}) => ({id, kind, delivered, failed: 0, active: 0, medianSeconds, distance: 100, energyPerDelivery: 4.2, onTimeRate: 0.9, streak: 1, last: null, reward: 0, ...extra});
const order = (id, vehicle, status, extra = {}) => ({id, kind: "deliver", from: place("Lou Malnati's"), to: place("333 South Wabash Avenue"), placedAt: 1000 - id, vehicle, status, seconds: null, reason: null, ...extra});

const standings = [
  standing("D2", "drone", 4, 80),
  standing("D1", "drone", 7, 95),
  standing("R1", "rover", 4, 70),
  standing("D3", "drone", 0, null),
  standing("A1", "android", 4, 70)
];

test("durations read in plain words", () => {
  assert.equal(duration(null), "—");
  assert.equal(duration(0.4), "under 1 s");
  assert.equal(duration(48.4), "48 s");
  assert.equal(duration(72), "1 min 12 s");
  assert.equal(duration(120), "2 min");
  assert.equal(duration(3840), "1 h 4 min");
  assert.equal(duration(7200), "2 h");
});

test("places use their real names and never print undefined", () => {
  assert.equal(placeName(place("  Union Station ")), "Union Station");
  assert.equal(placeName({x: 12.4, z: -45.6}), "an unnamed spot");
  assert.equal(placeName(null), "an unnamed spot");
});

test("vehicles keep their own id and numbered ids get a kind letter", () => {
  assert.equal(vehicleLabel("D3", "drone"), "D3");
  assert.equal(vehicleLabel(2, "rover"), "R2");
  assert.equal(vehicleLabel(5, "android"), "A5");
  assert.equal(vehicleLabel(1, "walker"), "W1");
});

test("the most deliveries come first and ties go to the faster median", () => {
  const rows = ranking(standings, [], "all");
  assert.deepEqual(rows.map(r => r.id), ["D1", "A1", "R1", "D2", "D3"]);
  assert.equal(rows[0].share, 1);
  assert.equal(rows[1].share, 4 / 7);
  assert.equal(rows.at(-1).share, 0);
});

test("equal counts and equal medians fall back to the label so the order never flickers", () => {
  const rows = ranking([standing("D9", "drone", 2, 60), standing("D4", "drone", 2, 60)], [], "all");
  assert.deepEqual(rows.map(r => r.id), ["D4", "D9"]);
});

test("a vehicle with no median sorts after one with a median at the same count", () => {
  const rows = ranking([standing("D1", "drone", 3, null), standing("D2", "drone", 3, 200)], [], "all");
  assert.deepEqual(rows.map(r => r.id), ["D2", "D1"]);
});

test("each row says what the vehicle is doing now and its own figures", () => {
  const orders = [order(1, "D1", "carrying", {to: place("Union Station")}), order(2, "R1", "assigned", {from: place("Willis Tower")}), order(3, "D2", "delivered", {seconds: 60})];
  const rows = ranking(standings, orders, "all");
  const byId = Object.fromEntries(rows.map(r => [r.id, r]));
  assert.equal(byId.D1.doing, "Carrying to Union Station");
  assert.equal(byId.R1.doing, "Collecting from Willis Tower");
  assert.equal(byId.D2.doing, "Waiting for an order");
  assert.equal(byId.D1.stats, "1 min 35 s median · 90% on time · 4.2% charge each");
  assert.equal(byId.D3.stats, "No deliveries yet");
});

test("the kind filter appears only once more than one kind exists", () => {
  assert.deepEqual(filtersFor([standing("D1", "drone", 1, 1), standing("D2", "drone", 1, 1)]), []);
  assert.deepEqual(filtersFor(standings), ["all", "drones", "rovers", "robots"]);
  assert.deepEqual(filtersFor([standing("D1", "drone", 1, 1), standing("W1", "walker", 0, null)]), ["all", "drones", "robots"]);
});

test("filtering keeps the ranking and rescales the bars to the leader shown", () => {
  assert.deepEqual(ranking(standings, [], "drones").map(r => r.id), ["D1", "D2", "D3"]);
  const robots = ranking(standings, [], "robots");
  assert.deepEqual(robots.map(r => r.id), ["A1"]);
  assert.equal(robots[0].share, 1);
  assert.deepEqual(ranking(standings, [], "rovers").map(r => r.id), ["R1"]);
});

test("totals read as one short line and leave out failures when there are none", () => {
  assert.equal(totalsLine({delivered: 12, failed: 0, open: 3, byKind: {}}), "12 delivered · 3 on the way");
  assert.equal(totalsLine({delivered: 12, failed: 2, open: 0, byKind: {}}), "12 delivered · 0 on the way · 2 failed");
});

test("the feed lists the latest deliveries in plain words with place names", () => {
  const orders = [
    order(5, "D3", "delivered", {seconds: 72}),
    order(4, "R1", "carrying"),
    order(3, "D1", "delivered", {from: null, to: place("Millennium Park"), seconds: 40}),
    order(2, "D2", "failed", {reason: "Low charge"})
  ];
  assert.deepEqual(deliveryFeed(orders, standings), [
    "D3 · Lou Malnati's to 333 South Wabash Avenue · 1 min 12 s",
    "D1 · to Millennium Park · 40 s"
  ]);
  assert.equal(deliveryFeed(orders, standings, 1).length, 1);
});

test("places reached on a visit read plainly in the feed and the totals without counting as deliveries", () => {
  const orders = [
    order(6, "D3", "arrived", {kind: "visit", from: null, seconds: 45}),
    order(5, "D1", "delivered", {seconds: 72}),
    order(4, "D2", "arrived", {kind: "survey", from: null, to: place("Grant Park"), seconds: 130})
  ];
  assert.deepEqual(deliveryFeed(orders, standings), [
    "D3 reached 333 South Wabash Avenue · 45 s",
    "D1 · Lou Malnati's to 333 South Wabash Avenue · 1 min 12 s",
    "D2 reached Grant Park · 2 min 10 s"
  ]);
  assert.equal(totalsLine({delivered: 12, failed: 0, visited: 1, open: 3, byKind: {}}), "12 delivered · 1 place reached · 3 on the way");
  assert.equal(totalsLine({delivered: 0, failed: 1, visited: 4, open: 0, byKind: {}}), "0 delivered · 4 places reached · 0 on the way · 1 failed");
  const record = vehicleRecord("D3", standings, orders);
  assert.ok(record.orders.some(line => /333 South Wabash Avenue · reached in 45 s/.test(line)), record.orders.join(" | "));
});

test("the latest decisions are one list whose lines say what each decision's own record says, and each line opens its own decision", () => {
  const entry = (id, order, machine, outcome = null) => ({decision: {id, order, machine}, outcome});
  const entries = [entry("v:H1#3", "H1", "R1"), entry("v:H1#2", "H1", "R2", {why: "given back"}), entry("v:H1#1", "H1", "R1", {why: "given back"}),
    entry("v:S4#1", "S4", "D2"), entry("v:S3#1", "S3", "D1"), entry("v:S2#1", "S2", "D1"), entry("v:S1#1", "S1", "D1")];
  const lineOf = ({decision, outcome}, waiting) => decision.machine + " · " + decision.order + " · " + (outcome ? outcome.why : waiting ? "on the way" : "no outcome recorded");
  const waiting = id => id === "v:H1#3" || id === "v:S4#1";
  assert.deepEqual(decisionFeed(entries, lineOf, waiting).map(item => [item.id, item.text]), [
    ["v:H1#3", "R1 · H1 · on the way"], ["v:H1#2", "R2 · H1 · given back"], ["v:H1#1", "R1 · H1 · given back"],
    ["v:S4#1", "D2 · S4 · on the way"], ["v:S3#1", "D1 · S3 · no outcome recorded"], ["v:S2#1", "D1 · S2 · no outcome recorded"]]);
  assert.deepEqual(decisionFeed(entries, lineOf, waiting, 1), [{id: "v:H1#3", order: "H1", machine: "R1", text: "R1 · H1 · on the way"}]);
});

test("a vehicle's record names the order behind each of its lines, so a line can open its decision", () => {
  const orders = [order(3, "D1", "carrying"), order(2, "D2", "delivered", {seconds: 30}), order(1, "D1", "delivered", {seconds: 72})];
  assert.deepEqual(vehicleRecord("D1", standings, orders).orderIds, [3, 1]);
});

test("with nothing delivered the orders on their way are listed instead", () => {
  const orders = [order(3, "D1", "carrying", {to: place("Union Station")}), order(2, null, "waiting", {to: place("Art Institute of Chicago")}), order(1, "D2", "assigned"), order(0, "D3", "failed")];
  assert.deepEqual(onTheWay(orders, standings), [
    "D1 carrying to Union Station",
    "Waiting for a vehicle · to Art Institute of Chicago",
    "D2 collecting from Lou Malnati's"
  ]);
});

test("a vehicle's record lists its own recent orders newest first", () => {
  const orders = [order(3, "D1", "carrying"), order(2, "D2", "delivered", {seconds: 30}), order(1, "D1", "delivered", {seconds: 72}), order(0, "D1", "failed", {reason: "Low charge"})];
  const record = vehicleRecord("D1", standings, orders);
  assert.equal(record.label, "D1");
  assert.equal(record.kind, "drone");
  assert.equal(record.headline, "7 delivered · 1 min 35 s median");
  assert.deepEqual(record.orders, [
    "Lou Malnati's to 333 South Wabash Avenue · carrying now",
    "Lou Malnati's to 333 South Wabash Avenue · 1 min 12 s",
    "Lou Malnati's to 333 South Wabash Avenue · failed, Low charge"
  ]);
  assert.equal(vehicleRecord("X9", standings, orders), null);
});

test("each vehicle's own model says honestly that it is not trained yet", () => {
  assert.deepEqual(modelSummary(standing("D1", "drone", 3, 50, {reward: 0})), {state: "Not trained yet · using the baseline rule", lines: []});
  assert.deepEqual(modelSummary(standing("D1", "drone", 3, 50, {reward: 12.345})), {state: "Not trained yet · using the baseline rule", lines: ["Reward so far 12.3"]});
  assert.deepEqual(modelSummary(standing("D1", "drone", 3, 50, {reward: 2, model: {updates: 0, words: [], rewardPerOrder: null, expectedPerOrder: null}})), {state: "Not trained yet · using the baseline rule", lines: ["Reward so far 2.0"]});
});

test("a trained vehicle's own model shows what it learned from, in plain words, and how its reward compares with what it expected", () => {
  const model = {updates: 372, words: ["avoids long windy trips", "prefers short trips"], rewardPerOrder: 0.4213, expectedPerOrder: 0.3871};
  assert.deepEqual(modelSummary(standing("D2", "drone", 3, 50, {reward: 156.7, model})), {
    state: "Learned from 372 of its own orders",
    lines: ["Avoids long windy trips · prefers short trips", "Reward per order 0.42 · its model expected 0.39", "Reward so far 156.7"]
  });
  const one = modelSummary(standing("D2", "drone", 3, 50, {reward: 1.5, model: {updates: 1, words: [], rewardPerOrder: 1.5, expectedPerOrder: 1}}));
  assert.equal(one.state, "Learned from 1 of its own orders");
  assert.deepEqual(one.lines, ["No strong habits yet", "Reward per order 1.50 · its model expected 1.00", "Reward so far 1.5"]);
});

test("a cancelled click counts as neither delivered nor failed for any machine on the panel", () => {
  const ledger = createLedger({vehicles: [{id: "D1", kind: "drone"}, {id: "D2", kind: "drone"}], store: {get: () => null, set: () => {}}, now: () => 0, place: "city:Chicago"});
  ledger.record({type: "order", id: "d", kind: "deliver", from: place("Lou Malnati's"), to: place("Union Station"), at: 0, due: 100});
  ledger.record({type: "assigned", id: "d", vehicle: "D1", at: 1});
  ledger.record({type: "pickup", id: "d", vehicle: "D1", at: 10});
  ledger.record({type: "delivered", id: "d", vehicle: "D1", at: 70, energy: 4});
  for (const [id, vehicle] of [["a", "D2"], ["w", null]]) {
    ledger.record({type: "order", id, kind: "visit", from: null, to: place("Millennium Park"), at: 80, due: null, by: "user"});
    if (vehicle) ledger.record({type: "assigned", id, vehicle, at: 81});
    assert.equal(ledger.record({type: "cancelled", id, ...(vehicle ? {vehicle} : {}), at: 90, reason: "Replaced by a later click"}).accepted, true);
  }
  const rows = ledger.standings(), orders = ledger.orders();
  assert.deepEqual(rows.map(r => [r.id, r.delivered, r.failed, r.visited, r.active]), [["D1", 1, 0, 0, 0], ["D2", 0, 0, 0, 0]]);
  assert.equal(totalsLine(ledger.totals()), "1 delivered · 0 on the way");
  assert.deepEqual(ranking(rows, orders).map(r => [r.label, r.delivered, r.doing]), [["D1", 1, "Waiting for an order"], ["D2", 0, "Waiting for an order"]]);
  assert.deepEqual(deliveryFeed(orders, rows), ["D1 · Lou Malnati's to Union Station · 1 min 10 s"]);
  assert.deepEqual(onTheWay(orders, rows), []);
  assert.equal(vehicleRecord("D2", rows, orders).headline, "No deliveries yet");
  assert.deepEqual(vehicleRecord("D2", rows, orders).orders, ["to Millennium Park · cancelled, Replaced by a later click"]);
});

test("when the ledger started again the Observatory says in plain words that the count and MiniMac's lessons began again, and why, and says nothing otherwise",()=>{
  assert.equal(countNote({restarted:true}),"The count and MiniMac's lessons began again because drones now fly at real speeds.");
  assert.equal(countNote({restarted:false}),null);
  assert.equal(countNote(null),null);
});

test("a decision opened from the board is shown with the model's state now, and shown again when that state changes", () => withFakeDom(({root}) => {
  const entry = {decision: {id: "v:S1#1", order: "S1", machine: "D1"}, outcome: null};
  const answer = {heard: false, reading: "waiting", expected: undefined};
  const decisions = {subscribe: () => () => {}, latest: () => [entry], waiting: () => true, entry: id => id === entry.decision.id ? entry : null, answer: () => answer, find: () => null};
  const shown = [];
  const decisionSheet = () => ({show: (decision, outcome, moment) => shown.push(["show", moment]), update: (decision, outcome, moment) => shown.push(["update", moment]), hide() {}});
  let running = true;
  const observatory = createObservatory(root, {ledger: () => null, follow() {}, decisions, decisionSheet, lineOf: ({decision}) => decision.order, running: () => running});
  const opener = root.querySelectorAll("button.obs-open").find(button => button.dataset.decision === entry.decision.id);
  assert.ok(opener, "the board lists the decision");
  opener.onclick();
  assert.deepEqual(shown, [["show", {answer, running: true}]]);
  observatory.render();
  assert.equal(shown.length, 1, "nothing changed, nothing is shown again");
  running = false;
  observatory.render();
  assert.deepEqual(shown.at(-1), ["update", {answer, running: false}]);
}));

test("the page tells the board's sheet and the Flight Record whether the model is running, by the one rule", () => {
  const page = readFileSync(new URL("../../scripts/world_lab.html", import.meta.url), "utf8");
  assert.match(page, /modelRunning=\(\)=>isRunning\(modelStatus\(\)\);/);
  assert.match(page, /createDecisionRecord\(\$\("decisionRecord"\),\{running:\(\)=>modelRunning\(\),/);
  assert.match(page, /createObservatory\(\$\("observatory"\), \{[^\n]*running: \(\) => modelRunning\(\),/);
});

test("a drone with no order that was sent to charge says so on the board and in its record, and an order comes first", () => {
  const states = {D1: "to charger", D2: "queued", D3: "charging", A1: "charging"};
  const orders = [order(1, "A1", "carrying", {to: place("Union Station")})];
  const rows = standings.map(row => ({...row, energyState: states[row.id] ?? null}));
  const byId = Object.fromEntries(ranking(rows, orders, "all").map(r => [r.id, r.doing]));
  assert.deepEqual(byId, {D1: "Going to charge", D2: "Going to charge", D3: "Charging", A1: "Carrying to Union Station", R1: "Waiting for an order"});
  assert.equal(vehicleRecord("D3", rows, []).doing, "Charging");
  assert.equal(vehicleRecord("D1", rows.map(row => ({...row, energyState: "charged"})), []).doing, "Waiting for an order");
});

test("the board reads each drone's charge state from the page when it draws", () => withFakeDom(({root}) => {
  const rows = [standing("D1", "drone", 0, null), standing("D2", "drone", 0, null)];
  const ledger = {standings: () => rows, orders: () => [], totals: () => ({delivered: 0, failed: 0, open: 0, byKind: {}}), subscribe: () => () => {}, restarted: null};
  const states = {D1: "to charger"};
  const observatory = createObservatory(root, {ledger: () => ledger, follow() {}, energyState: id => states[id] ?? null});
  observatory.render();
  assert.match(root.textContent, /Going to charge/);
  states.D1 = "charging";
  observatory.render();
  assert.match(root.textContent, /Charging/);
  assert.doesNotMatch(root.textContent, /Going to charge/);
}));

test("the page gives the board each drone's charge state and redraws it when a state changes", () => {
  const page = readFileSync(new URL("../../scripts/world_lab.html", import.meta.url), "utf8");
  assert.ok(page.includes("energyState: id => { const i = Number(/^D(\\d+)$/.exec(String(id))?.[1] ?? 0) - 1; return drone && i >= 0 ? drone.energy.drones[i] ?? null : null; }"));
  const showCharge = page.slice(page.indexOf("function showCharge(){"), page.indexOf("let energyShownAt"));
  assert.ok(showCharge.includes("if(stateChanged)lab.observatory.refresh();"));
});
