const {startFleet, clickPoints} = await import("./setup.mjs");
const which = process.argv[2] ?? "tree", P = await import(process.argv[3] ?? "../../scripts/pointing.js");
const spots = clickPoints({perKind: 6, edge: 0});
const out = [];
for (const seed of [1, 2, 3]) {
  const run = startFleet(seed), log = [];
  const fleet = run.fleet;
  let inner = 0;
  const handle = {go(x, z, name) { const t = performance.now(); const a = fleet.errand(x, z, name); inner = performance.now() - t; return a; },
    get errands() { return fleet.errands; }, get vehicles() { return fleet.vehicles; }, get energy() { return run.energy.snapshot(run.poses); }, get held() { return fleet.held; }, ledger: null};
  const original = run.logs.push.bind(run.logs);
  run.logs.push = row => { log.unshift(row); if (log.length > 120) log.pop(); return original(row); };
  const pointer = P.createPointer({fleet: () => handle, log, scale: () => 0.25, clock: () => performance.now()});
  run.runTo(30);
  for (const spot of spots) {
    const t = performance.now();
    pointer.send({x: spot.x, y: 0, z: spot.z, name: spot.label});
    const total = performance.now() - t;
    let refresh = 0;
    for (let k = 0; k < 60; k++) { run.step(); const r = performance.now(); pointer.refresh(); refresh = Math.max(refresh, performance.now() - r); }
    out.push({total, inner, pointer: total - inner, refresh});
    for (let k = 0; k < 600; k++) run.step();
  }
}
const q = (v, p) => { const s = [...v].sort((a, b) => a - b); return +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(3); };
for (const key of ["total", "inner", "pointer", "refresh"]) console.log(which, key.padEnd(8), "median", q(out.map(o => o[key]), .5), "p90", q(out.map(o => o[key]), .9), "max", +Math.max(...out.map(o => o[key])).toFixed(3), "ms over", out.length, "clicks");
