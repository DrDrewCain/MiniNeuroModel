import {readFileSync, writeFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
const R = new URL("../../scripts/", import.meta.url).pathname;
const {citySite} = await import(R + "city_layer.js");
const {placeChargers, createEnergy} = await import(R + "energy.js");
const {placeDeliveryPoints, createOrderStream} = await import(R + "delivery.js");
const {airspace, packagesFor, formation, createFleet} = await import(R + "flight.js");
const LW = await import(R + "living_world.js");
const target = +(process.argv[2] ?? 300), wallLimit = +(process.argv[3] ?? 200) * 1000, out = process.argv[4] ?? null, seed = +(process.argv[5] ?? 7);
const perRunWall = 20000, stallAfter = 1200;
const layer = JSON.parse(gunzipSync(readFileSync(R + "../assets/cities/chicago-downtown.json.gz")));
const manifest = JSON.parse(readFileSync(R + "../assets/models/manifest.json"));
const site = placeDeliveryPoints(placeChargers(citySite(layer, {manifest})));
const space = airspace(site, packagesFor(site, LW.rng(LW.hash(site.seed, "parcels"))));
const trips = [], counts = {assigned: 0, reassigned: 0, failed: 0, stalledRuns: 0, runs: 0, other: {}}, stalls = [];
let featureNames = null, simSeconds = 0;
const started = performance.now(), firstSeed = seed;
for (let runSeed = firstSeed; trips.length < target && performance.now() - started < wallLimit; runSeed++) {
  const poses = formation(space, space.home, 6).map(p => ({...p, yaw: 0}));
  const energy = createEnergy(space, 6), booked = [];
  const fleet = createFleet(space, poses, () => {}, () => {}, {energy, ledger: {record: event => booked.push(event)}});
  const stream = createOrderStream(site, {seed: runSeed});
  const blank = new Uint8Array(160 * 96 * 4), assigned = new Map(), runStart = performance.now();
  let lastDelivery = 0, runTrips = 0, runAssigned = 0;
  counts.runs += 1;
  fleet.send("survey");
  for (let n = 0; trips.length < target && performance.now() - runStart < perRunWall; n++) {
    fleet.tick(1 / 60);
    const order = stream.next(fleet.clock, fleet.openDeliveries);
    if (order) fleet.deliver(order);
    if (fleet.scanning) fleet.observe(blank, 160, 96);
    for (const event of booked.splice(0)) {
      if (event.type === "assigned") {
        counts.assigned += 1; runAssigned += 1;
        if (assigned.has(event.id)) counts.reassigned += 1;
        featureNames ??= Object.keys(event.bid?.features ?? {});
        assigned.set(event.id, event);
        continue;
      }
      if (event.type === "delivered") {
        const start = assigned.get(event.id);
        assigned.delete(event.id);
        lastDelivery = fleet.clock;
        if (!start) continue;
        const f = start.bid.features;
        trips.push({seed: runSeed, vehicle: event.vehicle, estimatedSeconds: f.seconds, estimatedEnergy: f.energy, length: f.length, climb: f.climb, charge: f.charge, took: event.at - start.at, spent: event.energy});
        runTrips += 1;
        continue;
      }
      if (event.type === "failed") counts.failed += 1;
      counts.other[event.type] = (counts.other[event.type] ?? 0) + 1;
    }
    if (fleet.clock - lastDelivery > stallAfter) { counts.stalledRuns += 1; stalls.push({seed: runSeed, deliveredBeforeStall: runTrips, stalledAtMinute: +(lastDelivery / 60).toFixed(1), openOrders: assigned.size, assignedEvents: runAssigned}); break; }
  }
  simSeconds += fleet.clock;
}
const quantile = (values, q) => { const sorted = [...values].sort((a, b) => a - b); return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]; };
const geo = values => Math.exp(values.reduce((a, b) => a + Math.log(b), 0) / values.length);
function describe(list) {
  const row = {trips: list.length};
  for (const [name, real, rated] of [["energy", "spent", "estimatedEnergy"], ["time", "took", "estimatedSeconds"]]) {
    const ratios = list.filter(t => t[real] > 0 && t[rated] > 0).map(t => t[real] / t[rated]);
    if (!ratios.length) { row[name] = null; continue; }
    const logs = ratios.map(Math.log), mean = logs.reduce((a, b) => a + b, 0) / logs.length;
    const spreadAroundOwnBias = Math.sqrt(logs.reduce((a, b) => a + (b - mean) ** 2, 0) / logs.length);
    row[name] = {n: ratios.length, geoMean: +geo(ratios).toFixed(3), p10: +quantile(ratios, 0.1).toFixed(3), median: +quantile(ratios, 0.5).toFixed(3), p90: +quantile(ratios, 0.9).toFixed(3),
      meanAbsLogRated: +(logs.reduce((a, b) => a + Math.abs(b), 0) / logs.length).toFixed(3), meanAbsLogAfterOwnBias: +(logs.reduce((a, b) => a + Math.abs(b - mean), 0) / logs.length).toFixed(3), sdLog: +spreadAroundOwnBias.toFixed(3),
      overBy25: +(ratios.filter(r => r > 1.25).length / ratios.length).toFixed(3), under: +(ratios.filter(r => r < 1).length / ratios.length).toFixed(3)};
  }
  return row;
}
const vehicles = [...new Set(trips.map(t => t.vehicle))].sort();
const byLength = [...trips].sort((a, b) => a.estimatedSeconds - b.estimatedSeconds), third = Math.ceil(byLength.length / 3);
const report = {seeds: [firstSeed, firstSeed + counts.runs - 1], deliveries: trips.length, simMinutes: +(simSeconds / 60).toFixed(1), wallSeconds: +((performance.now() - started) / 1000).toFixed(1), counts, stalls, featureNames,
  overall: describe(trips), perVehicle: Object.fromEntries(vehicles.map(v => [v, describe(trips.filter(t => t.vehicle === v))])),
  byEstimatedSeconds: {short: describe(byLength.slice(0, third)), middle: describe(byLength.slice(third, 2 * third)), long: describe(byLength.slice(2 * third))},
  medians: {estimatedSeconds: quantile(trips.map(t => t.estimatedSeconds), 0.5), took: quantile(trips.map(t => t.took), 0.5), estimatedEnergy: quantile(trips.map(t => t.estimatedEnergy), 0.5), spent: quantile(trips.map(t => t.spent), 0.5)}};
if (out) writeFileSync(out, JSON.stringify({report, trips}, null, 1));
console.log(JSON.stringify(report, null, 1));
