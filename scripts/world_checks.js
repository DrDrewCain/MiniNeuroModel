const MODES = ["drift", "episodic", "demo"];
const RANGES = ["plausible", "wide"];
const QUALITIES = ["low", "medium", "high"];
const GATE_SITES = [["racking", "x60", 11], ["racking", "x144", 5], ["workshop", "x25", 2], ["offices", "x25", 4], ["yard", "x25", 6], ["site", "x25", 7], ["maze", "room", 3], ["cargo", "room", 8]];
const SWEEP_SITES = [["racking", "x60", 11], ["workshop", "x25", 2], ["maze", "room", 3]];
const BENCH_SIZES = ["x4", "x9", "x25", "x60", "x144"];
const MIN_LOOKS = 216;
const WHOLE_DAY = [0, 24];
const NAMED_HOURS = Object.freeze({"night dim": [21, 28], "noon glare": [11.25, 12.75]});

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function fnv(bytes) {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, "0");
}

async function sha256(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

export function markerInfo(label, W, H) {
  let count = 0, x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let row = 0; row < H; row++) {
    for (let x = 0; x < W; x++) {
      if (label[4 * (row * W + x)] !== 4) continue;
      const y = H - 1 - row;
      count++;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
  }
  return count ? {count, box: [x0, y0, x1 + 1, y1 + 1]} : {count: 0, box: null};
}

export function audit(rgb, label, W, H) {
  let stray = 0, margin = 255;
  for (let k = 0; k < W * H; k++) {
    if (label && label[4 * k] === 4) continue;
    const r = rgb[4 * k], g = rgb[4 * k + 1], b = rgb[4 * k + 2];
    if (r > 200 && g < 94 && b > 135) stray++;
    margin = Math.min(margin, Math.max(201 - r, g - 93, 136 - b));
  }
  return {stray, margin};
}

const hit = (dock, box) => Boolean(dock && box && dock[0] < box[2] && box[0] < dock[2] && dock[1] < box[3] && box[1] < dock[3]);

function frameBytes(lab, cap) {
  const n = lab.W * lab.H, raw = new Uint8Array(n * 8);
  raw.set(cap.rgb);
  raw.set(cap.depth, n * 4);
  return raw;
}

function labelledBytes(lab, cap, label) {
  const n = lab.W * lab.H, raw = new Uint8Array(n * 9);
  raw.set(cap.rgb);
  raw.set(cap.depth, n * 4);
  for (let k = 0; k < n; k++) raw[n * 8 + k] = label[4 * k];
  return raw;
}

const detect = (lab, cap) => lab.post("/detect", frameBytes(lab, cap));

export function lookState(look) {
  return {seed: look.seed, tick: look.tick, mode: look.mode, range: look.range, over: {...look.over, sky: {hour: look.hour}}, quality: look.quality, paused: true};
}

function siteZones(lab) {
  const zones = lab.world.zones;
  return zones.length > 1 ? zones.slice(0, -1) : zones;
}

function freeSpot(lab, rect, random, clearance, tries = 300) {
  for (let i = 0; i < tries; i++) {
    const x = rect[0] + clearance + random() * Math.max(0.01, rect[1] - rect[0] - 2 * clearance);
    const z = rect[2] + clearance + random() * Math.max(0.01, rect[3] - rect[2] - 2 * clearance);
    if (!lab.blocked(x, z, clearance)) return [x, z];
  }
  return null;
}

async function loadAny(lab, [kind, size, seed]) {
  const ok = await lab.loadSite(kind, seed, size);
  if (!ok) return false;
  lab.state.busy = true;
  return true;
}

function available(catalogue, [kind, size]) {
  return catalogue.kinds.some(k => k.kind === kind && k.sizes.includes(size));
}

async function plainView(lab, pose) {
  const cap = await lab.capture(pose, {label: true, plain: true});
  return {cap, marker: markerInfo(cap.label, lab.W, lab.H)};
}

function rateTable(rows) {
  const by = new Map();
  for (const r of rows) {
    const key = r.distance.toFixed(1);
    const e = by.get(key) ?? {distance: r.distance, visible: 0, hits: 0, misses: 0};
    if (r.visible) { e.visible++; if (r.hit) e.hits++; else e.misses++; }
    by.set(key, e);
  }
  return [...by.values()].sort((a, b) => a.distance - b.distance).map(e => ({...e, rate: e.visible ? e.hits / e.visible : null}));
}

function reliableDistance(table, rate) {
  let best = 0;
  for (const e of table) {
    if (e.visible < 3) continue;
    if (e.rate < rate) break;
    best = e.distance;
  }
  return best;
}

async function sweep(lab, report) {
  const catalogue = await (await fetch("/sites.json", {cache: "no-store"})).json();
  const rows = [];
  for (const spec of SWEEP_SITES.filter(s => available(catalogue, s))) {
    if (!await loadAny(lab, spec)) continue;
    const random = lab.LW.rng(lab.LW.hash(spec[2], spec[0], "sweep"));
    const site = lab.site;
    const goals = [site.goals?.[0] ?? [0, 0]];
    const extra = freeSpot(lab, site.extent, random, 0.6);
    if (extra) goals.push(extra);
    for (const [gx, gz] of goals) {
      lab.setGoal(gx, gz);
      for (let d = 0; d < 12; d++) {
        const angle = d / 12 * Math.PI * 2 + random() * 0.2;
        let misses = 0;
        for (let distance = 1; distance <= 13.01; distance += 0.5) {
          const x = gx + Math.cos(angle) * distance, z = gz + Math.sin(angle) * distance;
          if (lab.blocked(x, z, 0.35)) continue;
          const pose = {x, z, yaw: Math.atan2(gz - z, gx - x)};
          const view = await plainView(lab, pose);
          const visible = view.marker.count > 0;
          const reading = visible ? await detect(lab, view.cap) : null;
          const ok = visible && hit(reading?.dock, view.marker.box);
          rows.push({site: spec.join(":"), distance, visible, hit: ok, pixels: view.marker.count});
          if (visible && !ok && distance > 4) misses++;
          if (misses >= 3) break;
        }
      }
      report("Sweep " + spec[0] + " " + spec[1] + " · " + rows.length + " poses");
    }
  }
  const table = rateTable(rows);
  return {poses: rows.length, table, d90: reliableDistance(table, 0.9), d50: reliableDistance(table, 0.5), sites: SWEEP_SITES.map(s => s.join(":"))};
}

function lookHour(LW, seed, name) {
  const [from, to] = NAMED_HOURS[name] ?? WHOLE_DAY;
  return (from + (to - from) * (LW.hash(seed, "gate-hour") % 1440) / 1440) % 24;
}

export function lookPlan(LW, total = MIN_LOOKS) {
  const looks = [];
  let k = 0;
  for (const range of RANGES) {
    for (const extreme of LW.EXTREMES) {
      const seed = LW.hash(k, "gate-seed");
      looks.push({name: extreme.name, range, mode: MODES[k % 3], over: extreme.over, seed, tick: LW.hash(k, "gate-tick") % 20000, hour: lookHour(LW, seed, extreme.name), quality: QUALITIES[k % 3]});
      k++;
    }
  }
  while (looks.length < total) {
    const seed = LW.hash(k, "gate-seed");
    looks.push({name: "random", range: RANGES[k % 2], mode: MODES[Math.floor(k / 2) % 3], over: null, seed, tick: LW.hash(k, "gate-tick") % 40000, hour: lookHour(LW, seed, "random"), quality: QUALITIES[k % 3]});
    k++;
  }
  return looks;
}

async function findPoses(lab, goal, rect, random, inView, want, limit, maxDistance) {
  const found = [];
  for (let attempt = 0; attempt < limit && found.length < want; attempt++) {
    let pose;
    if (inView) {
      const angle = random() * Math.PI * 2, distance = 1 + random() * Math.max(0.2, maxDistance - 1);
      const x = goal[0] + Math.cos(angle) * distance, z = goal[1] + Math.sin(angle) * distance;
      pose = {x, z, yaw: Math.atan2(goal[1] - z, goal[0] - x) + (random() - 0.5) * 0.7, distance};
    } else {
      const spot = freeSpot(lab, rect, random, 0.4, 40);
      if (!spot) continue;
      pose = {x: spot[0], z: spot[1], yaw: random() * Math.PI * 2, distance: Math.hypot(spot[0] - goal[0], spot[1] - goal[1])};
    }
    if (lab.blocked(pose.x, pose.z, 0.35)) continue;
    const view = await plainView(lab, pose);
    if (inView ? view.marker.count < 1 : view.marker.count !== 0) continue;
    found.push({pose, view});
  }
  return found;
}

function tally(records) {
  const t = {inView: 0, notInView: 0, plainHits: 0, livingHits: 0, plainOnly: 0, livingOnly: 0, livingFalse: 0, plainFalse: 0, stray: 0, margin: 255};
  for (const r of records) {
    if (r.inView) {
      t.inView++;
      if (r.plain.hit) t.plainHits++;
      if (r.living.hit) t.livingHits++;
      if (r.plain.hit && !r.living.hit) t.plainOnly++;
      if (r.living.hit && !r.plain.hit) t.livingOnly++;
    } else t.notInView++;
    if (r.living.dock && !r.living.hit) t.livingFalse++;
    if (r.plain.dock && !r.plain.hit) t.plainFalse++;
    t.stray += r.stray;
    t.margin = Math.min(t.margin, r.margin);
  }
  t.plainRate = t.inView ? t.plainHits / t.inView : null;
  t.livingRate = t.inView ? t.livingHits / t.inView : null;
  t.pass = t.livingHits >= t.plainHits && t.livingFalse === 0 && t.stray === 0;
  return t;
}

async function gate(lab, report) {
  const started = performance.now();
  const engine = await sha256(await (await fetch("/living_world.js", {cache: "no-store"})).text());
  const distance = lab.sweep ?? await sweep(lab, report);
  lab.sweep = distance;
  const maxDistance = Math.max(2, Math.min(distance.d90 || 6, 10));
  const catalogue = await (await fetch("/sites.json", {cache: "no-store"})).json();
  const sites = GATE_SITES.filter(s => available(catalogue, s));
  const looks = lookPlan(lab.LW);
  const records = [], lookRows = [], programs = [], determinism = {checked: 0, mismatches: 0, cases: []};
  for (let s = 0; s < sites.length; s++) {
    const spec = sites[s];
    if (!await loadAny(lab, spec)) continue;
    const zones = siteZones(lab);
    const before = lab.renderer.info.programs.length;
    const mine = looks.filter((_, i) => i % sites.length === s);
    for (let j = 0; j < mine.length; j++) {
      const look = mine[j];
      const random = lab.LW.rng(lab.LW.hash(look.seed, s, j, "poses"));
      const zone = zones[j % zones.length];
      const goal = freeSpot(lab, zone.rect, random, 0.6) ?? lab.site.goals?.[0] ?? [0, 0];
      lab.setGoal(goal[0], goal[1]);
      lab.world.set(lookState(look));
      lab.world.flush();
      lab.resize();
      const inView = await findPoses(lab, goal, zone.rect, random, true, 3, 40, maxDistance);
      const outView = await findPoses(lab, goal, zone.rect, random, false, 3, 30, maxDistance);
      const rows = [];
      for (const [list, isIn] of [[inView, true], [outView, false]]) {
        for (const {pose, view} of list) {
          const living = await lab.capture(pose);
          const [plainReading, livingReading] = [await detect(lab, view.cap), await detect(lab, living)];
          const colour = audit(living.rgb, view.cap.label, lab.W, lab.H);
          // Preserve the exact camera transform for replay. Even sub-pixel rounding changes the frame hash.
          const row = {inView: isIn, pose: [pose.x, pose.z, pose.yaw], distance: Math.round(pose.distance * 100) / 100, markerPixels: view.marker.count,
            plain: {dock: plainReading.dock, hit: hit(plainReading.dock, view.marker.box)}, living: {dock: livingReading.dock, hit: hit(livingReading.dock, view.marker.box)}, stray: colour.stray, margin: colour.margin, hash: fnv(living.rgb)};
          rows.push(row);
          records.push({...row, range: look.range, mode: look.mode});
        }
      }
      if (j % 8 === 0 && rows.length) {
        const first = rows[0];
        lab.world.set({...lookState(look), tick: look.tick + 97});
        lab.world.set(lookState(look));
        const again = await lab.capture({x: first.pose[0], z: first.pose[1], yaw: first.pose[2]});
        determinism.checked++;
        const same = fnv(again.rgb) === first.hash;
        if (!same) { determinism.mismatches++; determinism.cases.push({site: spec.join(":"), look: look.name}); }
      }
      lookRows.push({site: spec.join(":"), zone: zone.kind, goal: goal.map(v => Math.round(v * 100) / 100), look, state: {seed: lab.world.state().seed, tick: lab.world.state().tick, range: lab.world.state().range}, found: {inView: inView.length, notInView: outView.length}, poses: rows});
      report("Gate " + lookRows.length + "/" + looks.length + " looks · " + spec[0] + " " + spec[1]);
    }
    programs.push({site: spec.join(":"), before, after: lab.renderer.info.programs.length});
  }
  const totals = tally(records);
  const byRange = Object.fromEntries(RANGES.map(r => [r, tally(records.filter(x => x.range === r))]));
  const byMode = Object.fromEntries(MODES.map(m => [m, tally(records.filter(x => x.mode === m))]));
  const coverage = {looks: lookRows.length, extremes: new Set(lookRows.filter(l => l.look.name !== "random").map(l => l.look.name + "|" + l.look.range)).size, sites: [...new Set(lookRows.map(l => l.site))], zoneKinds: [...new Set(lookRows.map(l => l.zone))], modes: MODES, ranges: RANGES, qualities: QUALITIES};
  const pass = totals.pass && RANGES.every(r => byRange[r].pass) && determinism.mismatches === 0 && coverage.looks >= 200;
  const result = {schema: "minimac.living-world.gate.v1", version: lab.LW.VERSION, engine, models: lab.models, maxDistance, detectionDistance: distance, rule: "living in-view detections >= plain on identical poses (overall and per range), zero living false dock detections, zero stray badge pixels outside the marker", totals, byRange, byMode, determinism, programs, coverage, pass, seconds: Math.round((performance.now() - started) / 1000), looks: lookRows};
  await lab.post("/report/vision_gate", result);
  return {...result, summary: "Gate " + (pass ? "passed" : "FAILED") + " · " + coverage.looks + " looks · plain " + totals.plainHits + "/" + totals.inView + " · living " + totals.livingHits + "/" + totals.inView + " · false " + totals.livingFalse + " · stray " + totals.stray + " · margin " + totals.margin};
}

function roomData(row) {
  return {kind: row.family, seed: row.seed, size: "room", extent: [-5, 5, -4, 4], start: [row.camera[0], row.camera[1], row.camera[2]], goals: [row.goal], boxes: row.boxes, tags: row.boxes.map(() => "crate"), zones: [{name: "Bay 01", kind: "room", rect: [-5, 5, -4, 4]}], doors: [], waypoints: [], edges: [], shell: "room"};
}

function datasetLights(lab, row) {
  lab.sun.intensity = row.lights * 2.15;
  lab.hemi.intensity = row.lights * 1.85;
  lab.sun.position.set(10 * row.tint - 5, 6 + 5 * row.tint, 2.5 + 4 * row.tint);
  lab.sun.target.position.set(0, 0, 0);
  lab.sun.target.updateMatrixWorld();
  lab.renderer.shadowMap.needsUpdate = true;
}

function plainCase(lab, row) {
  const n = lab.W * lab.H;
  const cap = {rgb: new Uint8Array(n * 4), depth: new Uint8Array(n * 4), label: new Uint8Array(n * 4)};
  const pose = {x: row.camera[0], z: row.camera[1], yaw: row.camera[2]};
  lab.world.focus(pose.x, pose.z);
  lab.world.withPlain(() => { datasetLights(lab, row); lab.renderFront(pose, cap.rgb, cap.depth, cap.label); });
  if (row.missing) cap.depth.fill(0);
  return cap;
}

async function datasetRows() {
  return (await (await fetch("/frames/cases.json", {cache: "no-store"})).json()).filter(r => r.split !== "yard");
}

async function withLayout(lab, row, current) {
  const key = row.family + ":" + row.seed + ":" + JSON.stringify(row.boxes);
  if (current.key === key) return;
  await lab.loadSiteData(roomData(row));
  lab.state.busy = true;
  current.key = key;
}

async function calibrate(lab, report) {
  const rows = await datasetRows();
  const keepModels = lab.models;
  lab.models = false;
  const current = {key: ""};
  const results = [];
  try {
    for (const row of rows) {
      await withLayout(lab, row, current);
      lab.setGoal(row.goal[0], row.goal[1]);
      const cap = plainCase(lab, row);
      const result = await lab.post("/calibrate", labelledBytes(lab, cap, cap.label), {"X-Case": String(row.id)});
      results.push(result);
      if (results.length % 20 === 0) report("Calibrate " + results.length + "/" + rows.length);
    }
  } finally {
    lab.models = keepModels;
  }
  const mean = key => results.reduce((s, r) => s + r[key], 0) / Math.max(1, results.length);
  const lab_ = sumConfusions(results.map(r => r.confusion_lab).filter(Boolean));
  const stored = sumConfusions(results.map(r => r.confusion_stored).filter(Boolean));
  const out = {schema: "minimac.living-world.calibration.v1", models: false, cases: results.length, rgbMae: mean("rgb_mae"), rgbIdentical: mean("rgb_identical"), depthIdentical: mean("depth_identical"), maskIdentical: mean("mask_identical"), readoutLab: scoreOf(lab_), readoutStored: scoreOf(stored), worst: [...results].sort((a, b) => b.rgb_mae - a.rgb_mae).slice(0, 8).map(r => ({case: r.case, rgbMae: r.rgb_mae, maskIdentical: r.mask_identical}))};
  await lab.post("/report/calibration", out);
  return {...out, summary: "Calibration · " + out.cases + " cases · rgb MAE " + out.rgbMae.toFixed(2) + " · mask " + (out.maskIdentical * 100).toFixed(1) + "% · mIoU lab " + out.readoutLab.miou.toFixed(3) + " vs stored " + out.readoutStored.miou.toFixed(3)};
}

function sumConfusions(list) {
  const total = Array.from({length: 5}, () => new Array(5).fill(0));
  for (const m of list) for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) total[i][j] += m[i][j];
  return total;
}

export function scoreOf(matrix) {
  const iou = [];
  let correct = 0, all = 0;
  for (let c = 0; c < 5; c++) {
    const row = matrix[c].reduce((a, b) => a + b, 0), col = matrix.reduce((a, r) => a + r[c], 0), tp = matrix[c][c];
    correct += tp;
    all += row;
    iou.push(row > 0 ? tp / Math.max(1, row + col - tp) : null);
  }
  const present = iou.filter((v, c) => c > 0 && v !== null);
  return {miou: present.length ? present.reduce((a, b) => a + b, 0) / present.length : 0, accuracy: all ? correct / all : 0, iou, pixels: all, matrix};
}

async function score(lab, report) {
  const rows = await datasetRows();
  const keepModels = lab.models;
  lab.models = false;
  const current = {key: ""};
  const arms = {plain: [], living: [], plausible: [], wide: [], sitePlain: [], siteLiving: []};
  try {
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      await withLayout(lab, row, current);
      lab.setGoal(row.goal[0], row.goal[1]);
      const plain = plainCase(lab, row);
      const range = RANGES[Math.floor(i / 3) % 2];
      lab.world.set({seed: lab.LW.hash(i, "score"), tick: lab.LW.hash(i, "score-tick") % 30000, mode: MODES[i % 3], range, over: null, quality: "medium", paused: true});
      const living = await lab.capture({x: row.camera[0], z: row.camera[1], yaw: row.camera[2]});
      if (row.missing) living.depth.fill(0);
      const a = await lab.post("/readout", labelledBytes(lab, plain, plain.label));
      const b = await lab.post("/readout", labelledBytes(lab, living, plain.label));
      arms.plain.push(a.confusion);
      arms.living.push(b.confusion);
      arms[range].push(b.confusion);
      if (i % 20 === 0) report("Readout score " + i + "/" + rows.length);
    }
  } finally {
    lab.models = keepModels;
  }
  for (const spec of [["racking", "x60", 11], ["offices", "x25", 4]]) {
    if (!await loadAny(lab, spec)) continue;
    const random = lab.LW.rng(lab.LW.hash(spec[2], "score-site"));
    for (let k = 0; k < 30; k++) {
      const spot = freeSpot(lab, lab.site.extent, random, 0.4);
      if (!spot) continue;
      const pose = {x: spot[0], z: spot[1], yaw: random() * Math.PI * 2};
      const view = await plainView(lab, pose);
      lab.world.set({seed: lab.LW.hash(k, spec[0], "score"), tick: lab.LW.hash(k, "site-tick") % 30000, mode: MODES[k % 3], range: RANGES[k % 2], over: null, quality: "medium", paused: true});
      const living = await lab.capture(pose);
      arms.sitePlain.push((await lab.post("/readout", labelledBytes(lab, view.cap, view.cap.label))).confusion);
      arms.siteLiving.push((await lab.post("/readout", labelledBytes(lab, living, view.cap.label))).confusion);
    }
  }
  const scored = Object.fromEntries(Object.entries(arms).map(([k, v]) => [k, {...scoreOf(sumConfusions(v)), frames: v.length}]));
  const out = {schema: "minimac.living-world.readout.v1", checkpoint: "checkpoints/camera-11", models: false, rooms: {plain: scored.plain, living: scored.living, plausible: scored.plausible, wide: scored.wide, drop: scored.plain.miou - scored.living.miou}, sites: {plain: scored.sitePlain, living: scored.siteLiving, drop: scored.sitePlain.miou - scored.siteLiving.miou}};
  await lab.post("/report/readout_score", out);
  return {...out, summary: "Readout · rooms mIoU plain " + scored.plain.miou.toFixed(3) + " → living " + scored.living.miou.toFixed(3) + " · sites " + scored.sitePlain.miou.toFixed(3) + " → " + scored.siteLiving.miou.toFixed(3)};
}

async function measure(lab, seconds) {
  lab.state.busy = false;
  await sleep(2500);
  lab.frameTimes.length = 0;
  lab.cpuTimes.length = 0;
  await sleep(seconds * 1000);
  const f = lab.stats(lab.frameTimes), c = lab.stats(lab.cpuTimes);
  const size = lab.renderer.getDrawingBufferSize(new lab.T.Vector2());
  const out = {frame: [f.median, f.p95].map(v => Math.round(v * 10) / 10), work: [c.median, c.p95].map(v => Math.round(v * 10) / 10), fps: f.median ? Math.round(1000 / f.median) : 0, draws: lab.state.calls, triangles: lab.state.triangles, buffer: size.x + "x" + size.y, scale: lab.dyn.mode === "auto" ? lab.dyn.step : lab.dyn.mode, samples: lab.frameTimes.length};
  lab.state.busy = true;
  return out;
}

async function bench(lab, report) {
  const rows = [];
  lab.timing.sync = true;
  lab.timing.dpr = 2;
  lab.patrol = true;
  try {
    for (const size of BENCH_SIZES) {
      if (!await loadAny(lab, ["racking", size, 1])) continue;
      for (const quality of QUALITIES) {
        lab.world.set({quality});
        for (const scale of ["1", "auto"]) {
          lab.dyn.mode = scale;
          lab.dyn.step = 0;
          lab.dyn.history = [];
          lab.setCam("follow");
          lab.resize();
          const m = await measure(lab, 5);
          rows.push({size, boxes: lab.site.boxes.length, quality, scale, ...m});
          report("Bench " + size + " " + quality + " " + scale + " · " + m.frame[0] + " ms");
        }
      }
    }
  } finally {
    lab.timing.sync = false;
    lab.timing.dpr = null;
    lab.dyn.mode = "auto";
    lab.resize();
  }
  const limit = Object.fromEntries(QUALITIES.map(q => [q, rows.filter(r => r.quality === q && r.scale === "1" && r.frame[0] <= 34).map(r => r.size).pop() ?? null]));
  const out = {schema: "minimac.living-world.bench.v1", method: "headless Chrome, canvas CSS size of the lab stage, device pixel ratio emulated as 2 and capped per quality, follow camera plus the 160x96 robot camera pass every frame, patrol on, one-pixel readPixels each frame so GPU work is inside the measured time", gpu: lab.renderer.getContext().getParameter(lab.renderer.getContext().RENDERER), rows, practicalLimit: limit};
  await lab.post("/report/bench", out);
  return {...out, summary: "Bench · " + rows.length + " runs · 30 fps limit " + JSON.stringify(limit)};
}

const TASKS = {gate, sweep: async (lab, report) => { const out = await sweep(lab, report); lab.sweep = out; return {...out, summary: "Detection distance d90 " + out.d90 + " m · d50 " + out.d50 + " m · " + out.poses + " poses"}; }, calibrate, score, bench};

export async function run(lab, name, report = () => {}) {
  const task = TASKS[name];
  if (!task) throw new Error("Unknown check " + name);
  const before = lab.world.state();
  const site = lab.site ? [lab.site.kind, lab.site.size, lab.site.seed] : null;
  lab.state.busy = true;
  try {
    const result = await task(lab, report);
    lab.lastCheck = result;
    return result;
  } finally {
    lab.world.set({seed: before.seed, tick: before.tick, mode: before.mode, range: before.rangeChoice, over: null, quality: before.quality, paused: before.paused});
    if (site && lab.site && [lab.site.kind, lab.site.size, lab.site.seed].join(":") !== site.join(":") && site[1] !== "room") await lab.loadSite(site[0], site[2], site[1]);
    lab.state.busy = false;
  }
}
