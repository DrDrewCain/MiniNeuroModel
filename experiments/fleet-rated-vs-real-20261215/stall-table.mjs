import {readFileSync, writeFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
const R = new URL("../../scripts/", import.meta.url).pathname;
const {citySite} = await import(R + "city_layer.js");
const {placeChargers, createEnergy} = await import(R + "energy.js");
const {placeDeliveryPoints, createOrderStream} = await import(R + "delivery.js");
const {airspace, packagesFor, formation, createFleet} = await import(R + "flight.js");
const LW = await import(R + "living_world.js");
const from = +(process.argv[2] ?? 1), count = +(process.argv[3] ?? 20), horizon = +(process.argv[4] ?? 120) * 60, out = process.argv[5] ?? null, stallAfter = 1200, perSeedWall = 15000;
const layer = JSON.parse(gunzipSync(readFileSync(R + "../assets/cities/chicago-downtown.json.gz")));
const manifest = JSON.parse(readFileSync(R + "../assets/models/manifest.json"));
const site = placeDeliveryPoints(placeChargers(citySite(layer, {manifest})));
const space = airspace(site, packagesFor(site, LW.rng(LW.hash(site.seed, "parcels"))));
const rows = [];
for (let seed = from; seed < from + count; seed++) {
  const poses = formation(space, space.home, 6).map(p => ({...p, yaw: 0}));
  const energy = createEnergy(space, 6), booked = [];
  const fleet = createFleet(space, poses, () => {}, () => {}, {energy, ledger: {record: event => booked.push(event)}});
  const stream = createOrderStream(site, {seed});
  const blank = new Uint8Array(160 * 96 * 4), orders = new Map(), closed = new Set(), started = performance.now();
  let delivered = 0, failed = 0, assigned = 0, lastDelivery = 0, stalledAt = null;
  fleet.send("survey");
  while (fleet.clock < horizon && performance.now() - started < perSeedWall) {
    fleet.tick(1 / 60);
    const order = stream.next(fleet.clock, fleet.openDeliveries);
    if (order) fleet.deliver(order);
    if (fleet.scanning) fleet.observe(blank, 160, 96);
    for (const event of booked.splice(0)) {
      if (event.type === "order") orders.set(event.id, event);
      if (event.type === "assigned") assigned += 1;
      if (event.type === "failed") { failed += 1; closed.add(event.id); }
      if (event.type === "delivered") { delivered += 1; closed.add(event.id); lastDelivery = fleet.clock; }
    }
    if (fleet.clock - lastDelivery > stallAfter) { stalledAt = lastDelivery; break; }
  }
  const open = [...orders.values()].filter(o => !closed.has(o.id));
  rows.push({seed, stalled: stalledAt !== null, lastDeliveryMinute: +(lastDelivery / 60).toFixed(1), ranMinutes: +(fleet.clock / 60).toFixed(1), delivered, failed, placed: stream.placed, assigned,
    open: open.length, openPickups: [...new Set(open.map(o => o.from?.name))], charges: Array.from({length: 6}, (_, i) => Math.round(energy.charge(i)))});
  console.log(JSON.stringify(rows.at(-1)));
}
const stalled = rows.filter(r => r.stalled);
console.log(JSON.stringify({seeds: rows.length, stalled: stalled.length, medianDeliveredBeforeStall: stalled.map(r => r.delivered).sort((a, b) => a - b)[stalled.length >> 1] ?? null}));
if (out) writeFileSync(out, JSON.stringify(rows, null, 1));
