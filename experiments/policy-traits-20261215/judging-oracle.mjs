const sim = await import("../../scripts/policy_sim.js");
const {bidWeights} = await import("../../scripts/dispatch.js");
const JUDGE = sim.seeds(9101, 30);
const K = {drone: {speed: 18, perMetre: 0.011, perClimb: 0.01, windSlow: 0.04, windEnergy: 0.03, climbSeconds: 0}, rover: {speed: 3, perMetre: 0.005, perClimb: 0.08, windSlow: 0, windEnergy: 0, climbSeconds: 3}};
const oracleFor = (traits, cap) => Object.fromEntries(sim.FLEET.map(({id, kind}) => {
  const t = traits[id], k = K[kind];
  const energy = f => (f.length * k.perMetre * t.perDistance + f.climb * k.perClimb * t.perClimb) * (1 + k.windEnergy * t.wind * f.wind) / t.health;
  const seconds = f => f.length / (k.speed * t.speed) * (1 + k.windSlow * t.wind * f.wind) + k.climbSeconds * f.climb;
  const score = (f, b) => { const shift = seconds(f) - f.seconds + bidWeights.energy * (energy(f) - f.energy); return b + (cap ? Math.max(-cap * b, Math.min(cap * b, shift)) : shift); };
  return [id, {score, predictEnergy: energy, learn: () => true}];
}));
for (const trait of [9001, 9002, 9003, 9004, 9005, 9006]) {
  const traits = sim.traitsFor(trait);
  for (const cap of [0.35, 0]) {
    const gains = [], changed = [];
    for (const seed of JUDGE) {
      const base = sim.simulate({seed, traits}), oracle = sim.simulate({seed, traits, policies: oracleFor(traits, cap)});
      gains.push(oracle.rewardPerOrder - base.rewardPerOrder); changed.push(oracle.changedShare);
    }
    const s = sim.spread(gains);
    console.log("fleet", trait, cap ? "oracle capped 35%" : "oracle uncapped ", "paired", s.mean.toFixed(4), "SE", (s.sd / Math.sqrt(30)).toFixed(4), "changed picks", sim.spread(changed).mean.toFixed(3));
  }
}
