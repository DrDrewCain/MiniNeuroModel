import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
const R = new URL("../../scripts/", import.meta.url).pathname;
const {citySite} = await import(R + "city_layer.js");
const {placeChargers, createEnergy} = await import(R + "energy.js");
const {placeDeliveryPoints, createOrderStream} = await import(R + "delivery.js");
const {airspace, packagesFor, formation, createFleet} = await import(R + "flight.js");
const LW = await import(R + "living_world.js");
const seed = +(process.argv[2] ?? 7), wallLimit = +(process.argv[3] ?? 60) * 1000, stallAfter = 1200;
const layer = JSON.parse(gunzipSync(readFileSync(R + "../assets/cities/chicago-downtown.json.gz")));
const manifest = JSON.parse(readFileSync(R + "../assets/models/manifest.json"));
const site = placeDeliveryPoints(placeChargers(citySite(layer, {manifest})));
const space = airspace(site, packagesFor(site, LW.rng(LW.hash(site.seed, "parcels"))));
const poses = formation(space, space.home, 6).map(p => ({...p, yaw: 0}));
const energy = createEnergy(space, 6), booked = [], logs = [];
const fleet = createFleet(space, poses, event => logs.push({t: +fleet.clock.toFixed(1), ...event}), () => {}, {energy, ledger: {record: event => booked.push(event)}});
const stream = createOrderStream(site, {seed});
const blank = new Uint8Array(160 * 96 * 4), history = new Map(), closed = new Set(), started = performance.now();
let delivered = 0, lastDelivery = 0, stalled = false;
fleet.send("survey");
while (performance.now() - started < wallLimit) {
  fleet.tick(1 / 60);
  const order = stream.next(fleet.clock, fleet.openDeliveries);
  if (order) fleet.deliver(order);
  if (fleet.scanning) fleet.observe(blank, 160, 96);
  if (logs.length > 4000) logs.splice(0, 2000);
  for (const event of booked.splice(0)) {
    if (!event.id) continue;
    const list = history.get(event.id) ?? [];
    list.push(event);
    history.set(event.id, list);
    if (event.type === "delivered" || event.type === "failed") closed.add(event.id);
    if (event.type === "delivered") { delivered += 1; lastDelivery = fleet.clock; }
  }
  if (fleet.clock - lastDelivery > stallAfter) { stalled = true; break; }
}
const brief = e => { const {bid, ...rest} = e; return bid ? {...rest, bid: bid.value, estSeconds: bid.features?.seconds, estEnergy: bid.features?.energy, charge: bid.features?.charge} : rest; };
const open = [...history.entries()].filter(([id]) => !closed.has(id));
console.log(JSON.stringify({seed, stalled, delivered, lastDeliveryMinute: +(lastDelivery / 60).toFixed(1), clockMinute: +(fleet.clock / 60).toFixed(1), openDeliveries: fleet.openDeliveries, placed: stream.placed,
  charges: Array.from({length: 6}, (_, i) => Math.round(energy.charge(i)))}));
for (const [id, list] of open) {
  const order = list.find(e => e.type === "order");
  console.log(JSON.stringify({id, kind: order?.kind, from: order?.from, to: order?.to, due: order?.due, events: list.length, assigned: list.filter(e => e.type === "assigned").length, vehicles: [...new Set(list.filter(e => e.vehicle).map(e => e.vehicle))], last: list.slice(-4).map(brief)}));
}
const tail = logs.slice(-12).map(e => ({t: e.t, event: e.event, drone: e.drone, command: e.command, reason: e.reason, message: e.message}));
console.log("last flight log events:", JSON.stringify(tail));
