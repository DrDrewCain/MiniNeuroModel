import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {citySite, cityLookup} from "../../scripts/city_layer.js";
import {placeChargers, createEnergy} from "../../scripts/energy.js";
import {placeDeliveryPoints, createOrderStream} from "../../scripts/delivery.js";
import {airspace, packagesFor, formation, createFleet, destination} from "../../scripts/flight.js";
import {chooseVehicle, bid, placeName} from "../../scripts/dispatch.js";
import * as LW from "../../scripts/living_world.js";

const repoFile = path => readFileSync(new URL("../../" + path, import.meta.url));
const layer = JSON.parse(gunzipSync(repoFile("assets/cities/chicago-downtown.json.gz")));
const manifest = JSON.parse(repoFile("assets/models/manifest.json"));
let lookup = null;
export const site = placeDeliveryPoints(placeChargers(citySite(layer, {manifest, attach: {at: (x, z) => lookup.at(x, z)}})));
lookup = cityLookup(site.city);
export const space = airspace(site, packagesFor(site, LW.rng(LW.hash(site.seed, "parcels"))));
export const at = (x, z) => lookup.at(x, z);
export const nameOf = (x, z) => placeName(site, x, z);

export function startFleet(seed, {timer} = {}) {
  const poses = formation(space, space.home, 6).map(p => ({...p, yaw: 0}));
  const energy = createEnergy(space, 6), logs = [], booked = [], reports = [];
  const options = {energy, ledger: {record: event => booked.push(event)}};
  if (timer) options.timer = timer;
  const fleet = createFleet(space, poses, event => logs.push({t: fleet.clock, ...event}), (activity, detail = "") => reports.push({t: fleet.clock, activity, detail}), options);
  const stream = createOrderStream(site, {seed});
  const blank = new Uint8Array(160 * 96 * 4);
  fleet.send("survey");
  function step(dt = 1 / 60) {
    fleet.tick(dt);
    const order = stream.next(fleet.clock, fleet.openDeliveries);
    if (order) fleet.deliver(order);
    if (fleet.scanning) fleet.observe(blank, 160, 96);
    if (logs.length > 6000) logs.splice(0, 3000);
    if (reports.length > 600) reports.splice(0, 300);
    if (booked.length > 3000) booked.splice(0, 1500);
  }
  function runTo(clock) {
    while (fleet.clock < clock - 1e-9) step();
  }
  return {fleet, energy, poses, stream, logs, booked, reports, step, runTo};
}

export function clickTarget(x, z, label) {
  try { return {point: destination(space, x, z, label).to}; }
  catch (error) { return {problem: error.message}; }
}

export function offers(fleet, point) {
  const order = {id: "probe", kind: "click", to: point, payload: 0, due: undefined, at: fleet.clock};
  const pick = chooseVehicle(fleet.vehicles, order);
  const machines = fleet.vehicles.map(vehicle => {
    const pose = vehicle.pose(), straight = Math.hypot(point.x - pose.x, point.z - pose.z);
    if (vehicle.busy) return {id: vehicle.id, busy: true, straight, charge: vehicle.charge};
    const offer = bid(vehicle, order);
    return {id: vehicle.id, busy: false, straight, charge: vehicle.charge, value: offer.value, reason: offer.reason ?? null,
      length: offer.features?.length ?? null, seconds: offer.features?.seconds ?? null, climb: offer.features?.climb ?? null, energy: offer.features?.energy ?? null};
  });
  return {choice: pick.vehicle?.id ?? null, reason: pick.reason ?? null, machines};
}

export function clickPoints({perKind = 4, edge = 4, seed = 11} = {}) {
  const [x0, x1, z0, z1] = site.extent, random = LW.rng(LW.hash(seed, "clicks")), cell = 9;
  const byKind = new Map();
  for (let x = x0 + cell / 2; x < x1; x += cell) for (let z = z0 + cell / 2; z < z1; z += cell) {
    const here = at(x, z), kind = here.kind === "building" || here.kind === "part" ? "roof" : ["street", "plaza", "bridge", "pier"].includes(here.kind) ? "street" : here.kind;
    if (!byKind.has(kind)) byKind.set(kind, []);
    byKind.get(kind).push({x: +x.toFixed(2), z: +z.toFixed(2)});
  }
  const picked = [];
  for (const kind of ["roof", "street", "park", "water"]) {
    const pool = [...(byKind.get(kind) ?? [])];
    for (let k = 0; k < perKind && pool.length; k++) picked.push({kind, ...pool.splice(Math.floor(random() * pool.length), 1)[0]});
  }
  const inset = 0.6, sides = [[x0 + inset, null], [x1 - inset, null], [null, z0 + inset], [null, z1 - inset]];
  for (let k = 0; k < edge; k++) {
    const [fx, fz] = sides[k % 4], t = random();
    picked.push({kind: "edge", x: +(fx ?? x0 + t * (x1 - x0)).toFixed(2), z: +(fz ?? z0 + t * (z1 - z0)).toFixed(2)});
  }
  return picked.map(p => ({...p, label: nameOf(p.x, p.z).name}));
}
