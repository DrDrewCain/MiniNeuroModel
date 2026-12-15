const sim = await import("../../scripts/policy_sim.js");
const TRAIN = sim.seeds(1, 20), SECOND = sim.seeds(21, 20), JUDGE = sim.seeds(9101, 30);
const f = (s, d = 4) => s.mean.toFixed(d) + " ± " + s.sd.toFixed(d);
const r = sim.compare({train: TRAIN, second: SECOND, test: JUDGE});
console.log("PRIMARY fleet 9001");
for (const [k, v] of Object.entries(r.summary)) console.log(" ", k.padEnd(9), "reward", f(v.rewardPerOrder), "on time", f(v.onTimeRate, 3), "failed", f(v.failRate, 3), "paired", f(v.paired), "SE", (v.paired.sd / Math.sqrt(30)).toFixed(4), "contested", v.contestedShare.mean.toFixed(3), "changed", v.changedShare.mean.toFixed(3));
console.log("  energy error per vehicle (mean |log ratio|): " + Object.entries(r.energy).sort().map(([id, e]) => id + " " + e.predicted.toFixed(3) + " vs nominal " + e.nominal.toFixed(3) + " (" + e.trips + ")").join(" | "));
console.log("  machine spread: " + JSON.stringify(sim.machineSpread(r.machines)));
console.log("  traits against learned (energy factor at calm and flat, time factor, wind slope on energy):");
for (const {id} of sim.FLEET) {
  const t = sim.TRAITS[id], m = r.learned[id];
  console.log("   ", id, "health", t.health.toFixed(2), "perDistance", t.perDistance.toFixed(2), "perClimb", t.perClimb.toFixed(2), "wind", t.wind.toFixed(2), "speed", t.speed.toFixed(2),
    "| true energy factor", (t.perDistance / t.health).toFixed(2), "learned", Math.exp(m.energy[0]).toFixed(2), "wind slope", m.energy[1].toFixed(3), "| true time factor", (1 / t.speed).toFixed(2), "learned", Math.exp(m.seconds[0]).toFixed(2), "| words:", r.words[id].join("; "));
}
const rows = [];
for (let trait = 9002; trait <= 9006; trait++) {
  const s = sim.compare({train: TRAIN, second: SECOND, test: JUDGE, traits: sim.traitsFor(trait)}).summary.warm.paired;
  rows.push([trait, s.mean, s.sd / Math.sqrt(30)]);
}
console.log("SECONDARY fleets: " + rows.map(([t, m, se]) => t + " " + m.toFixed(4) + " (SE " + se.toFixed(4) + ")").join(" | ") + " · positive " + rows.filter(([, m]) => m > 0).length + " of 5");
