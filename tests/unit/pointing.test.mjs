import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {citySite, cityLookup} from "../../scripts/city_layer.js";
import {airspace, packagesFor, formation, createFleet} from "../../scripts/flight.js";
import {placeChargers, createEnergy} from "../../scripts/energy.js";
import {placeDeliveryPoints, createOrderStream} from "../../scripts/delivery.js";
import {createGestures, createPointer, aimOf, rowsAddedBy, nearerReason, distanceWords, durationWords} from "../../scripts/pointing.js";
import {rng, hash} from "../../scripts/living_world.js";

const chicago = JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/chicago-downtown.json.gz", import.meta.url))));
const manifest = JSON.parse(readFileSync(new URL("../../assets/models/manifest.json", import.meta.url)));
const site = placeDeliveryPoints(placeChargers(citySite(chicago, {manifest, label: "Chicago"})));
const space = airspace(site, packagesFor(site, rng(hash(site.seed, "parcels"))));
const scale = site.city.scale;
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

function fleetOnSite({settle = 10} = {}) {
  const poses = formation(space, space.home, 6).map(p => ({...p, yaw: 0}));
  const log = [], energy = createEnergy(space, 6);
  const fleet = createFleet(space, poses, row => { log.unshift(row); if (log.length > 120) log.pop(); }, () => {}, {energy, timer: () => 0});
  const handle = {go: fleet.errand, get errands() { return fleet.errands; }, get vehicles() { return fleet.vehicles; }, get energy() { return energy.snapshot(poses); }, get held() { return fleet.held; }};
  let wall = 0;
  const pointer = createPointer({fleet: () => handle, log, scale: () => scale, clock: () => wall});
  const fly = seconds => { for (let k = 0; k < Math.round(seconds * 60); k++) { fleet.tick(1 / 60); wall += 1000 / 60; } };
  const wait = ms => { wall += ms; };
  fleet.send("survey");
  fly(settle);
  const send = (x, z, name, y = 0) => pointer.send({x, y, z, name});
  return {fleet, poses, log, pointer, send, fly, wait};
}

function rankedFree(fleet, point) {
  return fleet.vehicles.filter(vehicle => !vehicle.busy).map(vehicle => ({id: vehicle.id, gap: flat(vehicle.pose(), point)})).sort((a, b) => a.gap - b.gap);
}

const indexOf = id => Number(id.slice(1)) - 1;

test("one click sends the nearest free drone at once and the readout names it", () => {
  const {fleet, poses, send, fly} = fleetOnSite();
  const target = {x: poses[3].x + 18, z: poses[3].z + 9};
  const ranked = rankedFree(fleet, target);
  assert.ok(ranked[1].gap > ranked[0].gap * 1.2, "the test point has one clear nearest drone");
  const shown = send(target.x, target.z, "Test street");
  assert.equal(shown.machine, ranked[0].id);
  assert.equal(shown.title, ranked[0].id + " on its way");
  const errand = fleet.errands.find(e => e.index === indexOf(shown.machine));
  assert.ok(errand && flat(errand.point, target) < 1e-6, "the named drone holds the errand for the clicked point");
  const before = flat(poses[indexOf(shown.machine)], target);
  fly(3);
  assert.ok(flat(poses[indexOf(shown.machine)], target) < before - 5, "the named drone is closing on the point");
});

test("the readout gives the distance and time the fleet quoted for the drone it sent", () => {
  const {poses, log, send} = fleetOnSite();
  const target = {x: poses[1].x + 40, z: poses[1].z + 20};
  const shown = send(target.x, target.z, "Quoted place");
  const quote = log.find(row => row.event === "dispatch" && row.command === "Quoted place");
  assert.equal(shown.machine, quote.vehicle);
  assert.equal(shown.detail, distanceWords(quote.route / scale) + " · " + durationWords(quote.bid.seconds));
});

test("the distance shown is the route the fleet quoted, not the straight line", () => {
  const {pointer} = scriptedFleet();
  const shown = pointer.send({x: 100, z: 0, name: "Round the tower"});
  assert.equal(shown.machine, "D1");
  assert.equal(shown.detail, "1.6 km · about 1 min");
});

function scriptedFleet() {
  const log = [], errands = [], sent = [];
  let refusal = null;
  const handle = {
    vehicles: [{id: "D1", kind: "drone", index: 0, busy: false, pose: () => ({x: 0, y: 3, z: 0})}],
    energy: {drones: ["working"]}, held: false,
    get errands() { return errands; },
    go(x, z, name) {
      if (refusal) return refusal;
      sent.push(name);
      errands.splice(0, errands.length, {index: 0, kind: "click", label: name, point: {x, y: 2.3, z}, arrived: false});
      log.unshift({event: "dispatch", command: name, vehicle: "D1", route: 400, bid: {seconds: 70}});
      return null;
    }
  };
  return {log, errands, sent, handle, refuse: reason => { refusal = reason; }, pointer: createPointer({fleet: () => handle, log, scale: () => 0.25, clock: () => 0})};
}

test("a reason the fleet gives instead of flying is shown as it is, and a later click on the spot sends", () => {
  const {sent, refuse, pointer} = scriptedFleet();
  refuse("The fleet is stopped");
  const shown = pointer.send({x: 60, z: 20, name: "Gate"});
  assert.equal(shown.title, "Not sent");
  assert.equal(shown.detail, "The fleet is stopped");
  assert.equal(shown.pin, null);
  assert.equal(sent.length, 0);
  refuse(null);
  const again = pointer.send({x: 60, z: 20, name: "Gate"});
  assert.equal(again.title, "D1 on its way");
  assert.equal(sent.length, 1);
});

test("a click low on a tower face says the drone holds above it, clear of the building", () => {
  const {fleet, poses, send} = fleetOnSite();
  let face = null;
  for (let ring = 10; ring < 200 && !face; ring += 4) for (let k = 0; k < 24 && !face; k++) {
    const x = poses[0].x + ring * Math.cos(k * Math.PI / 12), z = poses[0].z + ring * Math.sin(k * Math.PI / 12);
    if (space.height(x, z) > 12) face = {x, z};
  }
  assert.ok(face, "found a tall building near the fleet");
  const shown = send(face.x, face.z, "Tower face", 2);
  const stop = fleet.errands.find(e => e.index === indexOf(shown.machine)).point;
  assert.ok(stop.y - 2 > 10, "the drone stops well above the clicked point");
  assert.equal(shown.note, "Holds " + distanceWords((stop.y - 2) / scale) + " above the spot, clear of the building");
  const street = send(face.x + 400, face.z, "Open street");
  assert.equal(street.state, "going");
  assert.equal(street.note, null);
});

test("a second click on a spot whose errand has ended sends again", () => {
  const {errands, sent, pointer} = scriptedFleet();
  pointer.send({x: 100, z: 0, name: "Corner"});
  pointer.send({x: 100.5, z: 0, name: "Corner"});
  assert.equal(sent.length, 1);
  errands[0].arrived = true;
  assert.equal(pointer.refresh().title, "D1 is there");
  errands.length = 0;
  const after = pointer.refresh();
  assert.equal(after.title, "D1 got there");
  assert.equal(after.pin, null);
  const again = pointer.send({x: 100.5, z: 0, name: "Corner"});
  assert.equal(sent.length, 2);
  assert.equal(again.title, "D1 on its way");
});

test("the marker stays where the drone will stop over the clicked point until it arrives, then goes", () => {
  const {fleet, poses, pointer, send, fly} = fleetOnSite();
  const target = {x: poses[0].x + 20, z: poses[0].z - 12};
  const shown = send(target.x, target.z, "Short hop", 0.4);
  const stop = fleet.errands.find(e => e.index === indexOf(shown.machine)).point;
  assert.deepEqual(shown.pin, stop);
  assert.deepEqual([stop.x, stop.z], [target.x, target.z]);
  let arrivedView = null;
  for (let k = 0; k < 40 && !arrivedView; k++) {
    fly(1);
    const view = pointer.refresh();
    if (fleet.errands.find(e => e.index === indexOf(shown.machine))?.arrived) arrivedView = view;
    else assert.ok(view.pin, "marker shown while the drone is on its way");
  }
  assert.ok(arrivedView, "the drone arrived within 40 s");
  assert.equal(arrivedView.pin, null);
  assert.equal(arrivedView.title, shown.machine + " is there");
});

test("the latest click is the one the readout and marker describe", () => {
  const {fleet, poses, pointer, send, fly} = fleetOnSite();
  const first = {x: poses[2].x + 20, z: poses[2].z};
  const a = send(first.x, first.z, "First place");
  fly(1);
  const second = {x: poses[5].x - 25, z: poses[5].z + 15};
  const b = send(second.x, second.z, "Second place");
  assert.equal(b.state, "going");
  const pin = pointer.refresh().pin;
  assert.deepEqual([pin.x, pin.z], [second.x, second.z]);
  assert.equal(pointer.refresh().machine, b.machine);
  const taker = fleet.errands.find(e => e.kind === "click" && flat(e.point, second) < 1e-6);
  assert.equal("D" + (taker.index + 1), b.machine);
  assert.ok(a.machine);
});

test("a click that replaces an earlier one still on its way says so", () => {
  const {fleet, poses, send, fly} = fleetOnSite();
  const first = {x: poses[2].x + 60, z: poses[2].z};
  const a = send(first.x, first.z, "First place");
  fly(0.5);
  assert.equal(fleet.errands.find(e => e.kind === "click" && e.label === "First place")?.arrived, false);
  const second = {x: poses[5].x - 25, z: poses[5].z + 15};
  const b = send(second.x, second.z, "Second place");
  assert.equal(b.replaced, "Replaces First place · " + a.machine + " freed");
  assert.equal(fleet.errands.filter(e => e.kind === "click").length, 1);
});

test("clicking the same place again sends no second drone", () => {
  const {fleet, poses, send} = fleetOnSite();
  const target = {x: poses[0].x + 25, z: poses[0].z + 10};
  const first = send(target.x, target.z, "Same place");
  const again = send(target.x + 0.3, target.z - 0.3, "Same place");
  assert.equal(again.machine, first.machine);
  assert.equal(fleet.errands.filter(e => e.kind === "click").length, 1);
});

function busyDelivering() {
  const run = fleetOnSite({settle: 1});
  const stream = createOrderStream(site, {seed: 3, every: 0.01, first: 0, open: 6});
  for (let k = 0; k < 6; k++) {
    const order = stream.next(run.fleet.clock + k * 0.02, run.fleet.openDeliveries);
    if (order) run.fleet.deliver(order);
  }
  run.fly(2);
  return run;
}

test("when no drone can go the click waits, says the fleet's reason as it is, and keeps the marker", () => {
  const {fleet, log, send} = busyDelivering();
  assert.ok(fleet.vehicles.every(vehicle => vehicle.busy), "six deliveries leave no drone free in this set-up");
  const shown = send(0, 120, "One more");
  const logged = log.find(row => row.event === "waiting" && row.command === "One more");
  assert.equal(shown.state, "waiting");
  assert.equal(shown.title, "Not sent yet");
  assert.ok(logged.message.length > 0);
  assert.equal(shown.detail, logged.message);
  assert.deepEqual(shown.pin, {x: 0, y: 0, z: 120});
});

test("a drone that frees up later takes the waiting click and the readout follows", () => {
  const {fleet, log, pointer, send, fly} = busyDelivering();
  const shown = send(0, 120, "Later place");
  assert.equal(shown.state, "waiting");
  let view = shown;
  for (let k = 0; k < 400 && view.state === "waiting"; k++) { fly(1); view = pointer.refresh(); }
  assert.equal(view.state, "going");
  const taker = fleet.errands.find(e => e.kind === "click" && flat(e.point, {x: 0, z: 120}) < 1e-6);
  assert.equal(view.machine, "D" + (taker.index + 1));
  assert.equal(view.title, view.machine + " on its way");
  const quote = log.find(row => row.event === "dispatch" && row.command === "Later place");
  assert.equal(quote.vehicle, view.machine);
  assert.equal(view.detail, distanceWords(quote.route / scale) + " · " + durationWords(quote.bid.seconds));
});

test("when a nearer drone is carrying an order the readout names it and says so", () => {
  const {fleet, poses, send, fly} = busyDelivering();
  let carrier = null;
  for (let k = 0; k < 400 && !carrier; k++) {
    fly(1);
    const loaded = fleet.errands.find(e => e.kind === "deliver" && e.carrying && !e.winch) ?? null;
    if (loaded && fleet.vehicles.some(v => !v.busy)) carrier = loaded;
  }
  assert.ok(carrier, "a drone is carrying an order while another is free");
  const at = poses[carrier.index], target = {x: at.x + 6, z: at.z + 3};
  const ranked = fleet.vehicles.map(v => ({id: v.id, gap: flat(v.pose(), target)})).sort((a, b) => a.gap - b.gap);
  assert.equal(ranked[0].id, "D" + (carrier.index + 1));
  const shown = send(target.x, target.z, "Next to the carrier");
  assert.equal(shown.state, "going");
  assert.notEqual(shown.machine, ranked[0].id);
  assert.equal(shown.nearer, ranked[0].id + " is nearer but carrying an order");
});

test("the nearer-drone sentence uses the fleet's own reason and stays quiet when the sent drone is the nearest", () => {
  const ranked = [
    {id: "D4", gap: 10, busy: false, errand: null, power: "working"},
    {id: "D2", gap: 40, busy: false, errand: null, power: "working"}
  ];
  const passedForCharge = {bids: [{vehicle: "D4", value: null, reason: "D4 is nearer but at 21%"}, {vehicle: "D2", value: 30, reason: null}]};
  assert.equal(nearerReason({ranked, sent: "D2", dispatch: passedForCharge, scale: 0.25}), "D4 is nearer but at 21%");
  assert.equal(nearerReason({ranked, sent: "D4", dispatch: passedForCharge, scale: 0.25}), null);
  const charging = [{...ranked[0], power: "charging"}, ranked[1]];
  const lostOnCost = {bids: [{vehicle: "D4", value: 41, reason: null}, {vehicle: "D2", value: 30, reason: null}]};
  assert.equal(nearerReason({ranked: charging, sent: "D2", dispatch: lostOnCost, scale: 0.25}), "D4 is nearer but charging");
  assert.equal(nearerReason({ranked, sent: "D2", dispatch: lostOnCost, scale: 0.25}), "D4 is 120 m nearer, but D2 costs less to fly");
  const delivering = [{...ranked[0], busy: true, errand: {kind: "deliver", carrying: false}}, ranked[1]];
  assert.equal(nearerReason({ranked: delivering, sent: "D2", dispatch: {bids: [{vehicle: "D2", value: 30}]}, scale: 0.25}), "D4 is nearer but collecting an order");
  const noScore = {bids: [{vehicle: "D4", value: null, reason: null}, {vehicle: "D2", value: 30, reason: null}]};
  assert.equal(nearerReason({ranked, sent: "D2", dispatch: noScore, scale: 0.25}), null);
  const scoredLower = {bids: [{vehicle: "D4", value: 20, reason: null}, {vehicle: "D2", value: 30, reason: null}]};
  assert.equal(nearerReason({ranked, sent: "D2", dispatch: scoredLower, scale: 0.25}), null);
  const listed = why => ({bids: [{vehicle: "D2", value: 30}], nearer: [{vehicle: "D4", distance: 10, why, charge: 31, charging: false}]});
  assert.equal(nearerReason({ranked, sent: "D2", dispatch: listed("slower trip"), scale: 0.25}), "D4 is 120 m nearer, but D2 gets there sooner");
  assert.equal(nearerReason({ranked, sent: "D2", dispatch: listed("short of charge"), scale: 0.25}), "D4 is nearer but at 31%");
  assert.equal(nearerReason({ranked, sent: "D2", dispatch: listed("no way there"), scale: 0.25}), "D4 is nearer but has no way there");
  assert.equal(nearerReason({ranked: delivering, sent: "D2", dispatch: listed("on a delivery"), scale: 0.25}), "D4 is nearer but collecting an order");
  const chargingListed = {bids: [], nearer: [{vehicle: "D4", distance: 10, why: "slower trip", charge: 60, charging: true}]};
  assert.equal(nearerReason({ranked: charging, sent: "D2", dispatch: chargingListed, scale: 0.25}), "D4 is nearer but charging");
  const close = [{...ranked[0], gap: 39}, ranked[1]];
  assert.equal(nearerReason({ranked: close, sent: "D2", dispatch: lostOnCost, scale: 0.25}), null);
  const unknown = [{...ranked[0], busy: false, power: "working"}, ranked[1]];
  assert.equal(nearerReason({ranked: unknown, sent: "D2", dispatch: {bids: [{vehicle: "D2", value: 30}]}, scale: 0.25}), null);
});

test("when the fleet moves a click off another drone's spot the marker follows and the readout says so", () => {
  const run = fleetOnSite({settle: 2});
  const stream = createOrderStream(site, {seed: 5, every: 0.01, first: 0, open: 1});
  run.fleet.deliver(stream.next(run.fleet.clock, 0));
  run.fly(0.5);
  const delivery = run.fleet.errands.find(e => e.kind === "deliver");
  assert.ok(delivery, "a drone is on its way to a pickup");
  const clicked = {x: delivery.point.x + 0.4, z: delivery.point.z + 0.3};
  const shown = run.send(clicked.x, clicked.z, "By the pickup", 0.2);
  assert.equal(shown.state, "going");
  const taken = run.fleet.errands.find(e => e.kind === "click");
  const shift = flat(taken.point, clicked);
  assert.ok(shift >= 2.5 && shift <= 9, "the fleet moved the click to a stand " + shift.toFixed(2) + " units away");
  assert.equal(shown.machine, "D" + (taken.index + 1));
  assert.deepEqual([shown.pin.x, shown.pin.z], [taken.point.x, taken.point.z]);
  assert.equal(shown.note, "Stops " + distanceWords(shift / scale) + " off the spot: another drone is there");
});

test("a drone named as sent that does not move is not called on its way", () => {
  const {fleet, poses, pointer, send, fly, wait} = fleetOnSite();
  const target = {x: poses[4].x + 30, z: poses[4].z + 10};
  const shown = send(target.x, target.z, "Watched place");
  assert.equal(shown.title, shown.machine + " on its way");
  wait(5000);
  assert.equal(pointer.refresh().title, shown.machine + " is not moving yet");
  fly(3);
  assert.equal(pointer.refresh().title, shown.machine + " on its way");
  fleet.stop();
  assert.equal(pointer.refresh().title, shown.machine + " is not moving");
  assert.equal(pointer.refresh().detail, "The fleet is holding");
});

test("a point the fleet cannot fly to is refused in plain words and sends nothing", () => {
  const {fleet, send} = fleetOnSite();
  const [, x1, , z1] = site.extent;
  const shown = send(x1 + 40, z1 + 40, "Beyond the map");
  assert.equal(shown.state, "refused");
  assert.equal(shown.title, "Not sent");
  assert.ok(shown.detail.length > 0);
  assert.equal(shown.pin, null);
  assert.equal(fleet.errands.filter(e => e.kind === "click").length, 0);
});

test("a building click aims at the clicked spot, objects at their centre, open ground where clicked", () => {
  const lookup = cityLookup(site.city);
  let card = null, spot = null;
  for (let x = -200; x < 200 && !card; x += 3) for (let z = -200; z < 200 && !card; z += 3) {
    const here = lookup.at(x, z);
    if (here.kind === "building" && Math.hypot(here.box[0] - x, here.box[1] - z) > 15) { card = here; spot = {x, y: 30, z}; }
  }
  assert.ok(card, "found a building clicked far from its centre");
  assert.deepEqual(aimOf({item: card, hit: spot, ground: {x: spot.x + 50, z: spot.z}, extent: site.extent}), spot);
  const charger = {box: site.boxes[site.chargers[0].box], label: "charger"};
  const aimed = aimOf({item: charger, hit: {x: charger.box[0] + 0.3, y: 0.5, z: charger.box[1] - 0.2}, ground: null, extent: site.extent});
  assert.deepEqual([aimed.x, aimed.z], [charger.box[0], charger.box[1]]);
  assert.deepEqual(aimOf({ground: {x: 12, z: -40}, extent: site.extent}), {x: 12, y: 0, z: -40});
  assert.equal(aimOf({ground: {x: site.extent[1] + 5, z: 0}, extent: site.extent}), null);
  assert.equal(aimOf({ground: null, extent: site.extent}), null);
});

test("rows the fleet logged during a send are read from a newest-first, capped log", () => {
  const log = Array.from({length: 120}, (_, k) => ({event: "old", k}));
  const added = rowsAddedBy(log, () => { for (const k of [1, 2, 3]) { log.unshift({event: "new", k}); log.pop(); } });
  assert.deepEqual(added.map(row => row.k), [1, 2, 3]);
  const empty = [];
  assert.deepEqual(rowsAddedBy(empty, () => empty.unshift({event: "first"})).map(row => row.event), ["first"]);
});

const press = (id, x, y, extra = {}) => ({pointerId: id, clientX: x, clientY: y, button: 0, shiftKey: false, ctrlKey: false, ...extra});

test("a press without movement is a click, and so is a small tremor", () => {
  const gestures = createGestures();
  gestures.down(press(1, 100, 100));
  assert.equal(gestures.up(press(1, 100, 100)), true);
  gestures.down(press(2, 100, 100));
  gestures.move(press(2, 102, 101));
  assert.equal(gestures.up(press(2, 102, 101)), true);
});

test("a drag, even a slow one in one-pixel steps, is not a click", () => {
  const gestures = createGestures();
  gestures.down(press(1, 100, 100));
  gestures.move(press(1, 160, 130));
  assert.equal(gestures.up(press(1, 160, 130)), false);
  gestures.down(press(2, 100, 100));
  for (let k = 1; k <= 30; k++) gestures.move(press(2, 100 + k, 100));
  assert.equal(gestures.up(press(2, 130, 100)), false);
});

test("shift-drag, right button, control-click and pinch are not clicks", () => {
  const gestures = createGestures();
  gestures.down(press(1, 100, 100, {shiftKey: true}));
  assert.equal(gestures.move(press(1, 140, 100, {shiftKey: true})).rotate, true);
  assert.equal(gestures.up(press(1, 140, 100)), false);
  gestures.down(press(6, 100, 100, {shiftKey: true}));
  gestures.move(press(6, 103, 100, {shiftKey: true}));
  assert.equal(gestures.up(press(6, 103, 100)), false);
  gestures.down(press(2, 100, 100, {button: 2}));
  assert.equal(gestures.up(press(2, 100, 100, {button: 2})), false);
  gestures.down(press(3, 100, 100, {ctrlKey: true}));
  assert.equal(gestures.up(press(3, 100, 100)), false);
  gestures.down(press(4, 100, 100));
  gestures.down(press(5, 200, 100));
  gestures.move(press(5, 230, 100));
  assert.equal(gestures.up(press(4, 100, 100)), false);
  assert.equal(gestures.up(press(5, 230, 100)), false);
});

test("a pointer never pressed, cancelled or cleared on blur is not a click", () => {
  const gestures = createGestures();
  assert.equal(gestures.up(press(9, 10, 10)), false);
  gestures.down(press(1, 100, 100));
  gestures.cancel(press(1, 100, 100));
  assert.equal(gestures.up(press(1, 100, 100)), false);
  gestures.down(press(2, 100, 100));
  gestures.clear();
  gestures.down(press(3, 50, 50));
  assert.equal(gestures.up(press(3, 50, 50)), true, "a stale pointer from before a blur does not turn the next click into a drag");
});

test("a pinch move reports the other finger so the page can zoom about it", () => {
  const gestures = createGestures();
  gestures.down(press(1, 100, 100));
  gestures.down(press(2, 200, 100));
  const step = gestures.move(press(2, 220, 100));
  assert.deepEqual(step.other, {x: 100, y: 100});
  assert.deepEqual(step.from, {x: 200, y: 100});
  assert.equal(step.dx, 20);
});

test("distances and times read plainly", () => {
  assert.equal(distanceWords(423), "420 m");
  assert.equal(distanceWords(4), "10 m");
  assert.equal(distanceWords(1234), "1.2 km");
  assert.equal(durationWords(38), "about 40 s");
  assert.equal(durationWords(130), "about 2 min");
  assert.equal(distanceWords(null), null);
});
