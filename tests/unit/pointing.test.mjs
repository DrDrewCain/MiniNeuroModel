import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {citySite, cityLookup} from "../../scripts/city_layer.js";
import {airspace, packagesFor, formation, createFleet, expedition, motionOf} from "../../scripts/flight.js";
import {placeChargers, createEnergy} from "../../scripts/energy.js";
import {placeDeliveryPoints, createOrderStream, parcelKinds} from "../../scripts/delivery.js";
import {createLedger} from "../../scripts/ledger.js";
import {createGestures, createPointer, aimOf, rowsAddedBy, nearerReason, distanceWords} from "../../scripts/pointing.js";
import {rng, hash} from "../../scripts/living_world.js";
import {droneLimits} from "../../scripts/drone_limits.js";

const chicago = JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/chicago-downtown.json.gz", import.meta.url))));
const manifest = JSON.parse(readFileSync(new URL("../../assets/models/manifest.json", import.meta.url)));
const site = placeDeliveryPoints(placeChargers(citySite(chicago, {manifest, label: "Chicago"})));
const space = airspace(site, packagesFor(site, rng(hash(site.seed, "parcels"))));
const scale = site.city.scale;
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

function fleetOnSite({settle = 10, books = true, count = 6, where = space, survey = true} = {}) {
  const poses = formation(where, where.home, count).map(p => ({...p, yaw: 0}));
  const log = [], energy = createEnergy(where, count);
  const ledger = books ? createLedger({vehicles: poses.map((_, i) => ({id: "D" + (i + 1), kind: "drone"})), store: {get: () => null, set: () => {}}, now: () => 0, place: "pointing"}) : null;
  const fleet = createFleet(where, poses, row => { log.unshift(row); if (log.length > 120) log.pop(); }, () => {}, {energy, timer: () => 0, ledger: ledger && {record: event => ledger.record(event), enrol: vehicle => ledger.enrol(vehicle)}});
  const answers = [];
  const handle = {
    go(x, z, name) { answers.push(fleet.errand(x, z, name)); return answers.at(-1); },
    ledger, get errands() { return fleet.errands; }, get vehicles() { return fleet.vehicles; }, get energy() { return energy.snapshot(poses); }
  };
  let wall = 0;
  const pointer = createPointer({fleet: () => handle, log, scale: () => where === space ? scale : 1, clock: () => wall});
  const fly = seconds => { for (let k = 0; k < Math.round(seconds * 60); k++) { fleet.tick(1 / 60); wall += 1000 / 60; } };
  const wait = ms => { wall += ms; };
  if (survey) fleet.send("survey");
  fly(settle);
  const clicked = [];
  const send = (x, z, name, y = 0, building = false) => {
    let view = null;
    const rows = rowsAddedBy(log, () => { view = pointer.send({x, y, z, name, building}); });
    const ordered = rows.find(row => row.event === "command" && row.id);
    if (ordered) clicked.push(ordered.id);
    return view;
  };
  return {fleet, poses, log, ledger, answers, pointer, send, fly, wait, clicked};
}

function rankedFree(fleet, point) {
  return fleet.vehicles.filter(vehicle => !vehicle.busy).map(vehicle => ({id: vehicle.id, gap: flat(vehicle.pose(), point)})).sort((a, b) => a.gap - b.gap);
}

const indexOf = id => Number(id.slice(1)) - 1;

function pointAwayFromTheOthers(poses, index, reach) {
  const others = poses.filter((_, k) => k !== index), here = poses[index];
  const centre = {x: others.reduce((sum, p) => sum + p.x, 0) / others.length, z: others.reduce((sum, p) => sum + p.z, 0) / others.length};
  const away = Math.atan2(here.z - centre.z, here.x - centre.x);
  return {x: here.x + reach * Math.cos(away), z: here.z + reach * Math.sin(away)};
}
const clickOrders = run => run.fleet.errands.filter(e => run.clicked.includes(e.id));
const visits = ledger => ledger.orders(Infinity).filter(order => order.kind === "visit");
const booked = (ledger, id) => ledger.orders(Infinity).find(order => order.id === id) ?? null;

function everyDroneOnTypedErrands(run) {
  run.poses.forEach((pose, i) => {
    const away = {x: pose.x + 70 * Math.cos(i * 1.05), z: pose.z + 70 * Math.sin(i * 1.05)};
    assert.equal(run.fleet.sendTo([i], away.x, away.z, "Errand " + (i + 1)), null, "D" + (i + 1) + " takes a typed errand");
  });
  run.fly(1);
  assert.ok(run.fleet.vehicles.every(vehicle => vehicle.busy), "every drone is busy with a typed errand");
}

test("one click sends the nearest free drone at once and the readout names it", () => {
  const {fleet, poses, send, fly} = fleetOnSite();
  const target = pointAwayFromTheOthers(poses, 3, Math.hypot(18, 9));
  const ranked = rankedFree(fleet, target);
  assert.ok(ranked[1].gap > ranked[0].gap * 1.2, "the test point has one clear nearest drone");
  const shown = send(target.x, target.z, "Test street");
  assert.equal(shown.machine, ranked[0].id);
  assert.equal(shown.title, ranked[0].id + " on its way");
  const errand = fleet.errands.find(e => e.index === indexOf(shown.machine));
  assert.ok(errand && flat(errand.point, target) < 1e-6, "the named drone holds the errand for the clicked point");
  const before = flat(poses[indexOf(shown.machine)], target), stopping = droneLimits.cruise / droneLimits.braking, speedingUp = 3;
  fly(stopping + speedingUp);
  const halfOfWhatSpeedingUpFromRestCovers = droneLimits.speedUp * speedingUp * speedingUp / 4 * scale;
  assert.ok(flat(poses[indexOf(shown.machine)], target) < before - halfOfWhatSpeedingUpFromRestCovers, "the named drone is closing on the point");
});

test("the readout gives the route distance the fleet quoted for the drone it sent and no time, since the quoted time runs short", () => {
  const {poses, log, send} = fleetOnSite();
  const target = {x: poses[1].x + 40, z: poses[1].z + 20};
  const shown = send(target.x, target.z, "Quoted place");
  const quote = log.find(row => row.event === "dispatch" && row.command === "Quoted place");
  assert.equal(shown.machine, quote.vehicle);
  assert.ok(Number.isFinite(quote.bid.seconds), "the fleet still quotes a time");
  assert.equal(shown.detail, distanceWords(quote.route));
});

test("the distance shown is the route the fleet quoted, not the straight line", () => {
  const {pointer} = scriptedFleet();
  const shown = pointer.send({x: 100, z: 0, name: "Round the tower"});
  assert.equal(shown.machine, "D1");
  assert.equal(shown.detail, "1.6 km");
});

function scriptedFleet() {
  const log = [], errands = [], sent = [], book = [], at = {x: 0, y: 3, z: 0};
  let refusal = null, answer = null, busy = null, hover = 2.3, silent = false, noisy = false;
  const handle = {
    vehicles: [{id: "D1", kind: "drone", index: 0, busy: false, pose: () => ({...at})}],
    energy: {drones: ["working"]}, ledger: {orders: () => book.map(order => ({...order})).reverse()},
    get errands() { return errands; },
    go(x, z, name) {
      if (refusal) return refusal;
      sent.push(name);
      if (silent) return null;
      const id = "O" + (book.length + 1);
      book.push({id, kind: "visit", status: busy ? "waiting" : "assigned", reason: null});
      if (noisy) log.unshift({event: "command", command: "D3 to Depot", agents: 1}, {event: "waiting", id: "P9", command: "Parcel 9", message: "Parcel 9 has no carrier"});
      log.unshift({event: "command", id, command: name, agents: 1});
      if (busy) { log.unshift({event: "waiting", id, command: name, message: busy}); return null; }
      errands.splice(0, errands.length, {index: 0, id, kind: "click", label: name, point: {x, y: hover, z}, arrived: false});
      log.unshift({event: "dispatch", id, command: name, vehicle: "D1", drone: 1, from: [at.x, at.y, at.z], to: [x, hover, z], route: 1600, bid: {seconds: 70}, nearer: []});
      return answer;
    }
  };
  function takeLater(nearer) {
    const {id} = book.at(-1), x = 100, z = 0;
    errands.splice(0, errands.length, {index: 0, id, kind: "click", label: "Later", point: {x, y: hover, z}, arrived: false});
    log.unshift({event: "dispatch", id, command: "Later", vehicle: "D1", drone: 1, from: [at.x, at.y, at.z], to: [x, hover, z], route: 1760, bid: {seconds: 30}, nearer});
  }
  return {log, errands, sent, book, handle, at, takeLater,
    refuse: reason => { refusal = reason; }, keepTrying: sentence => { answer = sentence; }, hoverAt: y => { hover = y; }, allBusy: reason => { busy = reason; },
    booksNothing: () => { silent = true; }, otherRowsDuringSend: () => { noisy = true; },
    pointer: createPointer({fleet: () => handle, log, scale: () => 0.25, clock: () => 0})};
}

test("rows for other orders logged during the send are not read as the click's", () => {
  const busy = scriptedFleet();
  busy.otherRowsDuringSend();
  busy.allBusy("Every vehicle is busy or charging");
  const waiting = busy.pointer.send({x: 60, z: 20, name: "Gate"});
  assert.equal(waiting.title, "Not sent yet");
  assert.equal(waiting.detail, "Every vehicle is busy or charging");
  const free = scriptedFleet();
  free.otherRowsDuringSend();
  const going = free.pointer.send({x: 60, z: 20, name: "Gate"});
  assert.equal(going.title, "D1 on its way");
  assert.equal(going.detail, "1.6 km");
});

test("a send that books no order is not sent, even when the fleet gives no reason", () => {
  const {sent, booksNothing, pointer} = scriptedFleet();
  booksNothing();
  const shown = pointer.send({x: 60, z: 20, name: "Gate"});
  assert.equal(sent.length, 1);
  assert.equal(shown.title, "Not sent");
  assert.equal(shown.detail, "No order was booked for this click");
  assert.equal(shown.pin, null);
});

test("a waiting click taken later names the machine passed over, from the taker's dispatch row", () => {
  const {allBusy, takeLater, pointer} = scriptedFleet();
  allBusy("Every vehicle is busy or charging");
  assert.equal(pointer.send({x: 100, z: 0, name: "Later"}).state, "waiting");
  takeLater([{vehicle: "D4", distance: 120, nearerBy: 280, why: "on a delivery", charge: 60, charging: false}]);
  const view = pointer.refresh();
  assert.equal(view.title, "D1 on its way");
  assert.equal(view.detail, "1.8 km");
  assert.equal(view.nearer, "D4 is nearer but on a delivery");
});

test("a waiting click whose order the ledger shows closed is called off with the ledger's reason, and the spot sends again", () => {
  const {log, sent, book, allBusy, pointer} = scriptedFleet();
  allBusy("Every vehicle is busy or charging");
  assert.equal(pointer.send({x: 60, z: 20, name: "Gate"}).state, "waiting");
  Object.assign(book[0], {status: "cancelled", reason: "Withdrawn by the operator"});
  log.unshift({event: "scan"});
  const after = pointer.refresh();
  assert.equal(after.state, "ended");
  assert.equal(after.title, "Called off");
  assert.equal(after.detail, "Withdrawn by the operator");
  assert.equal(after.pin, null);
  allBusy(null);
  assert.equal(pointer.send({x: 60, z: 20, name: "Gate"}).title, "D1 on its way");
  assert.equal(sent.length, 2);
});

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

test("a click the fleet booked but cannot route yet is sent: it waits for a safe route with the fleet's words and is followed to arrival", () => {
  const {errands, sent, at, keepTrying, pointer} = scriptedFleet();
  keepTrying("D1 cannot find a safe route there yet; it will keep trying");
  const shown = pointer.send({x: 100, z: 0, name: "Behind the crane"});
  assert.equal(sent.length, 1);
  assert.equal(shown.state, "routing");
  assert.equal(shown.title, "D1 is waiting for a safe route");
  assert.equal(shown.note, "D1 cannot find a safe route there yet; it will keep trying");
  assert.deepEqual(shown.pin, errands[0].point);
  assert.equal(pointer.send({x: 100.4, z: 0, name: "Behind the crane"}).state, "routing");
  assert.equal(sent.length, 1, "a second click on the spot sends nothing while the order is open");
  Object.assign(at, {x: 40, z: 0});
  const moving = pointer.refresh();
  assert.equal(moving.title, "D1 on its way");
  assert.equal(moving.note, null);
  errands[0].arrived = true;
  assert.equal(pointer.refresh().title, "D1 is there");
});

test("on the real fleet a click whose order is booked is followed to arrival whatever the send answered", () => {
  const camp = placeDeliveryPoints(placeChargers(expedition("camp", 11, "medium", rng(11), manifest, {})));
  const plain = airspace(camp, packagesFor(camp, rng(hash(11, "parcels"))));
  let blocked = null;
  const guarded = new Proxy(plain, {get: (target, key) => key === "safe" ? (x, y, z) => !(blocked && Math.hypot(x - blocked.x, y - blocked.y, z - blocked.z) < .05) && target.safe(x, y, z) : target[key]});
  const run = fleetOnSite({where: guarded, settle: 1, survey: false});
  blocked = {...run.poses[3]};
  const spot = {x: 20.23, z: 19.39};
  const shown = run.send(spot.x, spot.z, "the south east field");
  const answer = run.answers.at(-1);
  const taken = clickOrders(run);
  assert.equal(taken.length, 1, "the click booked an order and a drone holds it");
  assert.notEqual(shown.state, "refused");
  assert.equal(shown.machine, "D" + (taken[0].index + 1));
  if (answer !== null) {
    assert.equal(shown.state, "routing");
    assert.equal(shown.note, answer);
  }
  run.fly(5);
  blocked = null;
  let view = run.pointer.refresh();
  for (let k = 0; k < 60 && view.state !== "there"; k++) { run.fly(1); view = run.pointer.refresh(); }
  assert.equal(view.title, shown.machine + " is there");
  assert.ok(flat(run.poses[indexOf(shown.machine)], spot) < 0.1);
});

test("a click on a building says the drone holds above it clear of the building; open ground says only the height", () => {
  const {pointer, hoverAt} = scriptedFleet();
  hoverAt(20);
  const open = pointer.send({x: 100, y: 0, z: 0, name: "Open field", building: false});
  assert.equal(open.note, "Holds 80 m above the spot");
  const roof = pointer.send({x: 300, y: 0, z: 0, name: "Warehouse", building: true});
  assert.equal(roof.note, "Holds 80 m above the spot, clear of the building");
});

test("a click low on a tower face says the drone holds above it, clear of the building", () => {
  const {fleet, poses, pointer} = fleetOnSite();
  let face = null;
  for (let ring = 10; ring < 200 && !face; ring += 4) for (let k = 0; k < 24 && !face; k++) {
    const x = poses[0].x + ring * Math.cos(k * Math.PI / 12), z = poses[0].z + ring * Math.sin(k * Math.PI / 12);
    if (space.height(x, z) > 12 && site.city.roofAt(x, z, 0) > 12) face = {x, z};
  }
  assert.ok(face, "found a tall building near the fleet");
  const aim = aimOf({ground: face, extent: site.extent, roofAt: site.city.roofAt});
  assert.equal(aim.building, true);
  const shown = pointer.send({...aim, y: 2, name: "Tower face"});
  const stop = fleet.errands.find(e => e.index === indexOf(shown.machine)).point;
  assert.ok(stop.y - 2 > 10, "the drone stops well above the clicked point");
  assert.equal(shown.note, "Holds " + distanceWords((stop.y - 2) / scale) + " above the spot, clear of the building");
  const street = pointer.send({...aimOf({ground: {x: face.x + 400, z: face.z}, extent: site.extent, roofAt: site.city.roofAt}), name: "Open street"});
  assert.equal(street.state, "going");
  assert.doesNotMatch(street.note ?? "", /building/);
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
  const motion = motionOf(space), drone = poses[indexOf(shown.machine)], ceiling = space.site.ceiling;
  const overEverything = (ceiling - drone.y) / motion.climb + (ceiling - stop.y) / motion.descent + flat(drone, stop) / motion.cruise;
  const ramps = motion.climb / motion.liftUp + motion.climb / motion.liftBraking + motion.descent / motion.liftUp + motion.descent / motion.liftBraking + motion.cruise / motion.speedUp + motion.cruise / motion.braking;
  const longestHop = Math.ceil(overEverything + ramps);
  let arrivedView = null;
  for (let k = 0; k < longestHop && !arrivedView; k++) {
    fly(1);
    const view = pointer.refresh();
    if (fleet.errands.find(e => e.index === indexOf(shown.machine))?.arrived) arrivedView = view;
    else assert.ok(view.pin, "marker shown while the drone is on its way");
  }
  assert.ok(arrivedView, "the drone arrived within the " + longestHop + " s a hop up to the ceiling, across and down takes");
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

test("a click beside a drone parked on a typed errand books its own order and names its own taker", () => {
  const run = fleetOnSite();
  const {fleet, poses, ledger, send, fly} = run;
  const depot = {x: poses[1].x + 20, z: poses[1].z + 10};
  assert.equal(fleet.sendTo([1], depot.x, depot.z, "Depot"), null);
  for (let k = 0; k < 40 && !fleet.errands.find(e => e.index === 1)?.arrived; k++) fly(1);
  assert.equal(fleet.errands.find(e => e.index === 1)?.arrived, true, "D2 is parked on its typed errand");
  const shown = send(depot.x + 1.3, depot.z, "Depot");
  assert.equal(run.clicked.length, 1, "the click booked an order of its own");
  assert.equal(booked(ledger, run.clicked[0])?.kind, "visit");
  const taken = clickOrders(run);
  assert.equal(taken.length, 1);
  assert.equal(shown.machine, "D" + (taken[0].index + 1));
  assert.notEqual(shown.machine, "D2");
  assert.equal(shown.state, "going");
});

test("a typed command to the click's own drone, under the same name, calls the click off and says by what", () => {
  const {fleet, poses, pointer, send} = fleetOnSite();
  const target = {x: poses[0].x + 25, z: poses[0].z + 10};
  const shown = send(target.x, target.z, "Shared name");
  assert.equal(fleet.sendTo([indexOf(shown.machine)], target.x + 0.5, target.z, "Shared name"), null);
  const after = pointer.refresh();
  assert.equal(after.state, "ended");
  assert.equal(after.title, shown.machine + " was called off");
  assert.equal(after.detail, "By the command: " + shown.machine + " to Shared name");
  assert.equal(after.pin, null);
});

test("a typed command to another drone under the same name leaves the click's readout on its own drone", () => {
  const {fleet, poses, pointer, send} = fleetOnSite();
  const target = {x: poses[0].x + 25, z: poses[0].z + 10};
  const shown = send(target.x, target.z, "Shared name");
  const other = (indexOf(shown.machine) + 1) % poses.length;
  assert.equal(fleet.sendTo([other], target.x + 0.5, target.z, "Shared name"), null);
  const after = pointer.refresh();
  assert.equal(after.machine, shown.machine);
  assert.equal(after.state, "going");
});

test("a typed errand under the same name does not take over a click that is still waiting", () => {
  const run = fleetOnSite();
  everyDroneOnTypedErrands(run);
  const spot = {x: run.poses[0].x - 30, z: run.poses[0].z + 20};
  assert.equal(run.send(spot.x, spot.z, "Shared name").state, "waiting");
  assert.equal(run.fleet.sendTo([0], spot.x, spot.z, "Shared name"), null);
  const after = run.pointer.refresh();
  assert.equal(after.state, "waiting");
  assert.equal(after.title, "Not sent yet");
  assert.deepEqual([after.pin.x, after.pin.z], [spot.x, spot.z]);
});

test("a typed place name sent to the same place as a live click calls the click off, and the spot can be clicked again", () => {
  const run = fleetOnSite();
  const {fleet, poses, ledger, pointer, send} = run;
  const target = {x: poses[0].x + 25, z: poses[0].z + 10};
  const shown = send(target.x, target.z, "The plaza");
  assert.equal(fleet.errand(target.x, target.z, "The plaza"), null);
  const after = pointer.refresh();
  assert.equal(after.state, "ended");
  assert.equal(after.title, shown.machine + " was called off");
  assert.equal(after.detail, "Replaced by The plaza");
  assert.equal(after.pin, null);
  const again = send(target.x, target.z, "The plaza");
  assert.equal(run.clicked.length, 2, "the second click booked its own order");
  assert.equal(booked(ledger, run.clicked[0])?.status, "cancelled");
  assert.equal(booked(ledger, run.clicked[1])?.kind, "visit");
  assert.equal(again.state, "going");
  assert.equal(again.machine, "D" + (clickOrders(run)[0].index + 1));
});

for (const books of [true, false]) {
  test("a waiting click dropped by a fleet-wide command says it was called off and by what, drops its marker, and the spot sends again" + (books ? "" : " (no ledger)"), () => {
    const run = fleetOnSite({books});
    everyDroneOnTypedErrands(run);
    const spot = {x: run.poses[0].x - 30, z: run.poses[0].z + 20};
    assert.equal(run.send(spot.x, spot.z, "Far corner").state, "waiting");
    assert.equal(run.fleet.send("survey"), null);
    const after = run.pointer.refresh();
    assert.equal(after.state, "ended");
    assert.equal(after.title, "Called off");
    assert.equal(after.detail, "By the command: Survey");
    assert.equal(after.pin, null);
    const again = run.send(spot.x, spot.z, "Far corner");
    assert.equal(run.clicked.length, 2, "the spot booked a second order");
    assert.equal(again.state, "going");
    assert.equal(again.machine, "D" + (clickOrders(run).find(order => order.id === run.clicked[1]).index + 1));
  });
}

test("a click on its way when a fleet-wide command lands says it was called off by that command, not by a later one, and the spot sends again", () => {
  const {fleet, poses, pointer, send} = fleetOnSite();
  const target = {x: poses[0].x + 25, z: poses[0].z + 10};
  const shown = send(target.x, target.z, "East field");
  assert.equal(fleet.send("home"), null);
  assert.equal(fleet.sendTo([indexOf(shown.machine)], target.x - 30, target.z, "Somewhere else"), null);
  const after = pointer.refresh();
  assert.equal(after.title, shown.machine + " was called off");
  assert.equal(after.detail, "By the command: Home");
  assert.equal(after.pin, null);
  assert.equal(send(target.x, target.z, "East field").state, "going");
});

test("a click on its way whose drone is sent to charge says so", () => {
  const {fleet, poses, pointer, send} = fleetOnSite();
  const target = {x: poses[0].x + 25, z: poses[0].z + 10};
  const shown = send(target.x, target.z, "Charge test");
  assert.equal(fleet.send("d" + shown.machine.slice(1) + " go recharge"), null);
  const after = pointer.refresh();
  assert.equal(after.title, shown.machine + " was called off");
  assert.equal(after.detail, "Sent to charge");
});

for (const books of [true, false]) {
  test("a typed place name sent to the same place as a waiting click calls it off, and the readout does not follow the typed order when a drone takes it" + (books ? "" : " (no ledger)"), () => {
    const run = fleetOnSite({books});
    everyDroneOnTypedErrands(run);
    const spot = {x: run.poses[0].x - 30, z: run.poses[0].z + 20};
    assert.equal(run.send(spot.x, spot.z, "Far corner").state, "waiting");
    assert.equal(run.fleet.errand(spot.x, spot.z, "Far corner"), null);
    assert.equal(run.fleet.send("d1 back to survey"), null);
    run.fly(1);
    assert.equal(clickOrders(run).length, 0, "the click's own order is held by no drone");
    assert.ok(run.fleet.errands.some(order => order.label === "Far corner" && order.id !== null && !run.clicked.includes(order.id)), "a freed drone took the typed order");
    const after = run.pointer.refresh();
    assert.equal(after.state, "ended");
    assert.equal(after.title, "Called off");
    assert.equal(after.detail, "Replaced by Far corner");
    assert.equal(after.pin, null);
  });
}

test("a command to one drone does not call off a waiting click, even when the fleet is that one drone", () => {
  const run = fleetOnSite({count: 1});
  const away = {x: run.poses[0].x + 60, z: run.poses[0].z};
  assert.equal(run.fleet.sendTo([0], away.x, away.z, "Errand"), null);
  run.fly(1);
  const spot = {x: run.poses[0].x - 30, z: run.poses[0].z + 20};
  assert.equal(run.send(spot.x, spot.z, "Far corner").state, "waiting");
  assert.equal(run.fleet.sendTo([0], away.x, away.z + 20, "Another errand"), null);
  run.fly(0.5);
  assert.equal(run.pointer.refresh().state, "waiting");
});

test("without a ledger a waiting click takes its order id from its own rows and follows the drone that takes it", () => {
  const run = fleetOnSite({books: false});
  everyDroneOnTypedErrands(run);
  const spot = {x: run.poses[0].x - 30, z: run.poses[0].z + 20};
  const rows = rowsAddedBy(run.log, () => assert.equal(run.send(spot.x, spot.z, "Far corner").state, "waiting"));
  const ordered = rows.find(row => row.event === "command" && row.command === "Far corner");
  assert.ok(ordered.id, "the click's command row names its order");
  assert.equal(rows.find(row => row.event === "waiting").id, ordered.id);
  assert.equal(run.fleet.send("d1 back to survey"), null);
  let view = run.pointer.refresh();
  for (let k = 0; k < 20 && view.state === "waiting"; k++) { run.fly(0.5); view = run.pointer.refresh(); }
  assert.deepEqual(run.clicked, [ordered.id]);
  const taker = clickOrders(run)[0];
  assert.equal(taker.id, ordered.id);
  assert.equal(view.machine, "D" + (taker.index + 1));
  assert.ok(["going", "still"].includes(view.state));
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
  assert.equal(view.detail, distanceWords(quote.route));
});

test("when a nearer drone is on a delivery the readout names it and says so", () => {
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
  assert.equal(shown.nearer, ranked[0].id + " is nearer but on a delivery");
});

test("the nearer-drone sentence comes from the fleet's dispatch row alone and stays quiet when no machine was passed over", () => {
  const row = (nearer, extra = {}) => ({vehicle: "D2", from: [0, 3, 0], to: [40, 2.3, 0], nearer, ...extra});
  const listed = (why, extra = {}) => row([{vehicle: "D4", distance: 40, nearerBy: 120, why, charge: 31, charging: false, ...extra}]);
  assert.equal(nearerReason({dispatch: listed("slower trip")}), "D4 is 120 m nearer, but D2 gets there sooner");
  assert.equal(nearerReason({dispatch: listed("not priced, slower to reach")}), "D4 is 120 m nearer, but D2 gets there sooner");
  assert.equal(nearerReason({dispatch: listed("short of charge")}), "D4 is nearer but the way is too long for its charge");
  assert.equal(nearerReason({dispatch: listed("short of charge", {charge: 100})}), "D4 is nearer but the way is too long for its charge");
  assert.equal(nearerReason({dispatch: listed("short of charge", {charge: null})}), "D4 is nearer but the way is too long for its charge");
  assert.equal(nearerReason({dispatch: listed("no way there")}), "D4 is nearer but has no way there");
  assert.equal(nearerReason({dispatch: listed("on a delivery")}), "D4 is nearer but on a delivery");
  assert.equal(nearerReason({dispatch: listed("on another errand")}), "D4 is nearer but on another errand");
  assert.equal(nearerReason({dispatch: listed("charging as you asked", {charging: true})}), "D4 is nearer but charging as you asked");
  assert.equal(nearerReason({dispatch: listed("slower trip", {charging: true})}), "D4 is nearer but charging");
  assert.equal(nearerReason({dispatch: listed("busy", {charging: true})}), "D4 is nearer but charging");
  assert.equal(nearerReason({dispatch: row([{vehicle: "D4", distance: 120, nearerBy: 40, why: "busy"}, {vehicle: "D5", distance: 48, nearerBy: 112, why: "on a delivery"}])}), "D5 is nearer but on a delivery");
  assert.equal(nearerReason({dispatch: listed("slower trip", {nearerBy: 9.9})}), null);
  assert.equal(nearerReason({dispatch: listed("slower trip", {nearerBy: 10})}), "D4 is 10 m nearer, but D2 gets there sooner");
  assert.equal(nearerReason({dispatch: row([])}), null);
  assert.equal(nearerReason({dispatch: row(undefined)}), null);
  assert.equal(nearerReason({dispatch: null}), null);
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

test("a drone clicked while the fleet is held flies there under a card that never says it is not moving", () => {
  const {fleet, poses, pointer, send, fly} = fleetOnSite();
  fleet.stop();
  fly(6);
  const shown = send(poses[4].x + 30, poses[4].z + 10, "Clicked place");
  const index = Number(shown.machine.slice(1)) - 1, start = {...poses[index]}, said = new Set();
  for (let n = 0; n < 200 * 60 && !["there", "done"].includes(pointer.refresh().state); n++) {
    const before = {...poses[index]};
    fly(1 / 60);
    if (flat(poses[index], before) / scale * 60 > 1) said.add(pointer.refresh().title);
  }
  assert.ok(flat(poses[index], start) / scale > 20, "the clicked drone did not fly");
  assert.deepEqual([...said].filter(title => title.includes("not moving")), []);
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
  const {fleet, ledger, send} = fleetOnSite();
  const [, x1, , z1] = site.extent;
  const shown = send(x1 + 40, z1 + 40, "Beyond the map");
  assert.equal(shown.state, "refused");
  assert.equal(shown.title, "Not sent");
  assert.ok(shown.detail.length > 0);
  assert.equal(shown.pin, null);
  assert.equal(fleet.errands.filter(e => e.kind === "click").length, 0);
  assert.equal(visits(ledger).length, 0);
});

test("a building click aims at the clicked spot, objects at their centre, open ground where clicked, and each says whether it is over a building", () => {
  const lookup = cityLookup(site.city), roofAt = site.city.roofAt;
  let card = null, spot = null;
  for (let x = -200; x < 200 && !card; x += 3) for (let z = -200; z < 200 && !card; z += 3) {
    const here = lookup.at(x, z);
    if (here.kind === "building" && Math.hypot(here.box[0] - x, here.box[1] - z) > 15) { card = here; spot = {x, y: 30, z}; }
  }
  assert.ok(card, "found a building clicked far from its centre");
  assert.deepEqual(aimOf({item: card, hit: spot, ground: {x: spot.x + 50, z: spot.z}, extent: site.extent, roofAt}), {...spot, building: true});
  const charger = {box: site.boxes[site.chargers[0].box], label: "charger"};
  const aimed = aimOf({item: charger, hit: {x: charger.box[0] + 0.3, y: 0.5, z: charger.box[1] - 0.2}, ground: null, extent: site.extent, roofAt});
  assert.deepEqual([aimed.x, aimed.z], [charger.box[0], charger.box[1]]);
  assert.equal(aimed.building, roofAt(charger.box[0], charger.box[1], 0) > 0);
  let open = null;
  for (let x = -200; x < 200 && !open; x += 7) for (let z = -200; z < 200 && !open; z += 7) if (lookup.at(x, z).kind !== "building" && roofAt(x, z, 0) === 0) open = {x, z};
  assert.ok(open, "found open ground");
  assert.deepEqual(aimOf({ground: open, extent: site.extent, roofAt}), {x: open.x, y: 0, z: open.z, building: false});
  assert.equal(aimOf({ground: {x: spot.x, z: spot.z}, extent: site.extent, roofAt}).building, true);
  assert.deepEqual(aimOf({ground: {x: 12, z: -40}, extent: site.extent}), {x: 12, y: 0, z: -40, building: false});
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

test("distances read plainly", () => {
  assert.equal(distanceWords(423), "420 m");
  assert.equal(distanceWords(4), "10 m");
  assert.equal(distanceWords(1234), "1.2 km");
  assert.equal(distanceWords(null), null);
});

function flatTown(scale) {
  const half = 4000 * scale, ceiling = 120 * scale, site = {kind: "city", extent: [-half, half, -half, half], ceiling, start: [0, 0], seed: 3, zones: [], city: {scale}};
  const safe = (x, y, z) => Math.abs(x) <= half && Math.abs(z) <= half && y >= 0 && y <= ceiling;
  return {site, safe, height: () => 0, home: {x: 0, y: 10 * scale, z: 0}};
}

function clickInTown(scale, nearerBy) {
  const space = flatTown(scale), at = metres => metres * scale, log = [];
  const busy = {x: 3000, z: 600}, poses = [{x: 0, y: at(10), z: 0, yaw: 0}, {x: at(busy.x), y: at(10), z: at(busy.z), yaw: 0}];
  const fleet = createFleet(space, poses, row => log.unshift(row), () => {}, {timer: () => 0});
  const handle = {go: (x, z, name) => fleet.errand(x, z, name), get errands() { return fleet.errands; }, get vehicles() { return fleet.vehicles; }, energy: {drones: ["working", "working"]}, ledger: null};
  const pointer = createPointer({fleet: () => handle, log, scale: () => scale, clock: () => 0});
  const spot = (name, x, z) => ({name, x: at(x), z: at(z), set: {x: at(x), y: 0, z: at(z)}});
  fleet.deliver({id: "P1", kind: "deliver", from: spot("Pickup", busy.x, busy.z * 2), to: spot("Drop", busy.x, busy.z * 4), parcel: parcelKinds[0], payload: parcelKinds[0].kg, due: 900});
  const target = (busy.x ** 2 + busy.z ** 2 - nearerBy ** 2) / (2 * (busy.x - nearerBy));
  const shown = pointer.send({x: at(target), z: 0, name: "Same corner"});
  return {title: shown.title, detail: shown.detail, nearer: shown.nearer};
}

test("the same click in the same real place reads the same on the card at scale 1 and at a quarter, because every length the fleet books is metres", () => {
  for (const nearerBy of [25, 6]) {
    const plain = clickInTown(1, nearerBy), mapped = clickInTown(0.25, nearerBy);
    assert.deepEqual(mapped, plain, "nearer by " + nearerBy + " m");
    assert.match(plain.title, /^D1 /);
  }
  assert.equal(clickInTown(1, 25).nearer, "D2 is nearer but on a delivery");
  assert.equal(clickInTown(1, 6).nearer, null);
});

test("after Home a drone clicked and then stopped by a typed stop is shown as not moving while the fleet holds", () => {
  const {fleet, poses, log, pointer, send, fly} = fleetOnSite();
  fleet.send("home");
  for (let n = 0; n < 300 && !log.some(row => row.event === "arrived" && row.command === "Home"); n++) fly(1);
  assert.ok(log.some(row => row.event === "arrived" && row.command === "Home"), "the fleet never got home");
  const shown = send(poses[3].x + 30, poses[3].z + 10, "The far gate");
  fly(3);
  assert.equal(pointer.refresh().title, shown.machine + " on its way");
  fleet.send("stop");
  fly(5);
  assert.equal(pointer.refresh().title, shown.machine + " is not moving");
  assert.equal(pointer.refresh().detail, "The fleet is holding");
});
