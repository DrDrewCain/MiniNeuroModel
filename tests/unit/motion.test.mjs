import test from "node:test";
import assert from "node:assert/strict";
import {routeFleet, fleetPlan, flightPlan, advanceFlight, motionOf, cornerSpeed, createFleet} from "../../scripts/flight.js";
import {droneLimits, droneLimitSources} from "../../scripts/drone_limits.js";
import {FLIGHT_LIMITS} from "../../scripts/energy.js";

const frame = 1 / 60;
const approved = {speedUp: 4, braking: 5, climb: 5, descent: 4, cruise: 15, liftUp: 4, liftBraking: 5, sliding: 1, crawl: 1, belowLane: [1.5, 0.5, 0], turning: 0.2, yaw: 2.3};

function flatTown(scale) {
  const half = 1000 * scale, ceiling = 120 * scale, site = {kind: "city", extent: [-half, half, -half, half], ceiling, start: [0, 0], seed: 3, zones: [], city: {scale}};
  const safe = (x, y, z) => Math.abs(x) <= half && Math.abs(z) <= half && y >= 0 && y <= ceiling;
  return {site, safe, height: () => 0, boxes: [], home: {x: 0, y: 10 * scale, z: 0}};
}

const starts = [[-400, 10, -300], [-400, 30, -290], [-380, 10, -300], [-380, 50, -290], [-360, 10, -300], [-360, 70, -290]];
const ends = [[300, 40, 250], [300, 10, 260], [320, 60, 250], [320, 20, 260], [340, 10, 250], [340, 80, 260]];
const placed = (scale, points) => points.map(([x, y, z]) => ({x: x * scale, y: y * scale, z: z * scale, yaw: 0}));

function peaksOf(paths, scale) {
  const peaks = {speed: 0, speedUp: 0, braking: 0, climb: 0, descent: 0, vertical: 0};
  for (const path of paths) {
    let before = null;
    for (let n = 1; n < path.length; n++) {
      const [vx, vy, vz] = [0, 1, 2].map(c => (path[n][c] - path[n - 1][c]) / frame / scale);
      peaks.speed = Math.max(peaks.speed, Math.hypot(vx, vz));
      peaks.climb = Math.max(peaks.climb, vy);
      peaks.descent = Math.max(peaks.descent, -vy);
      if (before) {
        const ax = (vx - before[0]) / frame, az = (vz - before[2]) / frame, flat = Math.hypot(before[0], before[2]);
        peaks.braking = Math.max(peaks.braking, Math.hypot(ax, az));
        if (flat > 1e-9) peaks.speedUp = Math.max(peaks.speedUp, (ax * before[0] + az * before[2]) / flat);
        peaks.vertical = Math.max(peaks.vertical, Math.abs(vy - before[1]) / frame);
      }
      before = [vx, vy, vz];
    }
  }
  return peaks;
}

function withinLimits(peaks, label) {
  const slack = 1e-6;
  assert.ok(peaks.speed <= droneLimits.cruise + slack, label + " flew at " + peaks.speed + " m/s");
  assert.ok(peaks.speedUp <= droneLimits.speedUp + slack, label + " sped up at " + peaks.speedUp + " m/s²");
  assert.ok(peaks.braking <= droneLimits.braking + slack, label + " turned or braked at " + peaks.braking + " m/s²");
  assert.ok(peaks.climb <= droneLimits.climb + slack, label + " climbed at " + peaks.climb + " m/s");
  assert.ok(peaks.descent <= droneLimits.descent + slack, label + " descended at " + peaks.descent + " m/s");
  assert.ok(peaks.vertical <= Math.max(droneLimits.liftUp, droneLimits.liftBraking) + slack, label + " changed vertical speed at " + peaks.vertical + " m/s²");
}

function tracked(plan) {
  return plan.tracks.map(({data, end}) => Array.from({length: end + 1}, (_, n) => [data[n * 7], data[n * 7 + 1], data[n * 7 + 2]]));
}

function staged(stages, poses) {
  const paths = poses.map(p => [[p.x, p.y, p.z]]);
  for (const {paths: legs} of stages) {
    while (legs.some(leg => leg.length)) legs.forEach((leg, i) => {
      if (leg.length) advanceFlight(leg, poses[i], frame);
      paths[i].push([poses[i].x, poses[i].y, poses[i].z]);
    });
  }
  return paths;
}

test("the drone limits are one table in metres and seconds, turned into scene units once per site by its scale", () => {
  assert.deepEqual({...droneLimits, belowLane: [...droneLimits.belowLane]}, approved);
  const quarter = flatTown(0.25), plain = {site: {kind: "valley"}};
  const scaled = motionOf(quarter);
  for (const [name, value] of Object.entries(approved)) assert.deepEqual(scaled[name], name === "yaw" ? value : Array.isArray(value) ? value.map(cap => cap * 0.25) : value * 0.25, name);
  assert.deepEqual({...motionOf(plain)}, approved);
  assert.equal(motionOf(quarter), scaled);
  assert.deepEqual(Object.keys(droneLimitSources), Object.keys(approved));
  assert.ok(Object.values(droneLimitSources).every(source => typeof source === "string" && source.length > 20));
});

test("planned tracks on a flat town keep to the limits in metres at scale 1 and at a quarter, and reach them", () => {
  for (const scale of [1, 0.25]) {
    const space = flatTown(scale), plan = routeFleet(space, placed(scale, starts), placed(scale, ends)), peaks = peaksOf(tracked(plan), scale);
    withinLimits(peaks, "scale " + scale);
    const reached = 1e-6;
    assert.ok(peaks.speed >= droneLimits.cruise - reached && peaks.climb >= droneLimits.climb - reached && peaks.descent >= droneLimits.descent - reached, "scale " + scale + " " + JSON.stringify(peaks));
    assert.ok(peaks.speedUp >= droneLimits.speedUp - reached && peaks.braking >= droneLimits.braking - reached, "scale " + scale + " " + JSON.stringify(peaks));
  }
});

test("the same flight in metres takes the same frames at scale 1 and at a quarter", () => {
  const [plain, quarter] = [1, 0.25].map(scale => routeFleet(flatTown(scale), placed(scale, starts), placed(scale, ends)).tracks.map(track => track.end));
  assert.deepEqual(quarter, plain);
});

test("the stage fallback flies under the same limits at both scales, for a fleet and for one drone", () => {
  for (const scale of [1, 0.25]) {
    const space = flatTown(scale), poses = placed(scale, starts);
    withinLimits(peaksOf(staged(fleetPlan(space, poses, placed(scale, ends)), poses), scale), "fleet stages at scale " + scale);
    const [one] = placed(scale, starts), legs = flightPlan(space, one, placed(scale, ends)[0]);
    withinLimits(peaksOf(staged([{paths: [legs]}], [one]), scale), "one drone's stages at scale " + scale);
  }
});

const towers = [[-200, -150, 40, 40, 35], [-50, -40, 60, 30, 55], [60, 60, 30, 60, 25], [150, 150, 50, 50, 45], [-120, 40, 30, 30, 60], [80, -90, 40, 40, 30]];
const roofMarginInUnits = 0.35;

function townOfRoofs(scale, raisedBy = 0) {
  const half = 1000 * scale, ceiling = 120 * scale;
  const boxes = towers.map(([x, z, w, d, h]) => [x * scale, z * scale, w * scale, d * scale, (h + raisedBy) * scale]);
  const site = {kind: "city", extent: [-half, half, -half, half], ceiling, start: [0, 0], seed: 5, zones: [], city: {scale}};
  const height = (x, z) => boxes.reduce((top, [bx, bz, w, d, h]) => Math.abs(x - bx) <= w / 2 && Math.abs(z - bz) <= d / 2 ? Math.max(top, h) : top, 0);
  const safe = (x, y, z) => Math.abs(x) <= half && Math.abs(z) <= half && y >= height(x, z) && y <= ceiling;
  return {site, safe, height, home: {x: 0, y: 10 * scale, z: 0}};
}

const townStarts = [[-400, 10, -240], [-340, 10, -300], [-340, 10, -240], [-280, 10, -300], [-280, 10, -240]];
const townEnds = [[300, 10, 310], [360, 10, 250], [360, 10, 310], [420, 10, 250], [420, 10, 310]];

function flownIn(space, scale) {
  const plan = routeFleet(space, placed(scale, townStarts), placed(scale, townEnds)), paths = tracked(plan);
  const metres = paths.map(path => path.slice(1).reduce((sum, p, n) => sum + Math.hypot(p[0] - path[n][0], p[1] - path[n][1], p[2] - path[n][2]), 0) / scale);
  return {frames: plan.tracks.map(track => track.end), metres, peaks: peaksOf(paths, scale), tops: paths.map(path => Math.max(...path.map(p => p[1])) / scale)};
}

test("over a town whose roofs set the lanes, the same flights take the same frames and metres at scale 1 and at a quarter, within the limits", () => {
  const evened = roofMarginInUnits / 0.25 - roofMarginInUnits;
  const plain = flownIn(townOfRoofs(1, evened), 1), quarter = flownIn(townOfRoofs(0.25), 0.25);
  withinLimits(plain.peaks, "scale 1 town");
  withinLimits(quarter.peaks, "quarter-scale town");
  assert.ok(Math.max(...plain.tops) > 50, "the roofs set the lanes: " + plain.tops);
  assert.deepEqual(quarter.frames, plain.frames);
  quarter.metres.forEach((metres, i) => assert.ok(Math.abs(metres - plain.metres[i]) < 1e-6, "drone " + (i + 1) + " flew " + metres + " m against " + plain.metres[i] + " m"));
});

test("a drone is priced on the path the planner flies: up to the lane over the tallest roof on its line, or round a tower above the ceiling, then across and down", () => {
  for (const scale of [1, 0.25]) for (const raisedBy of [0, 70]) {
    const space = townOfRoofs(scale, raisedBy), [from] = placed(scale, [[-100, 10, -100]]), [to] = placed(scale, [[100, 10, 100]]);
    const flown = tracked(routeFleet(space, [from], [to]))[0], highest = Math.max(...flown.map(p => p[1]));
    const quote = createFleet(space, [{...from}], () => {}, () => {}).vehicles[0].routeTo(to, undefined, {payload: 0});
    const label = "scale " + scale + ", towers raised " + raisedBy + " m", lane = Math.max(...quote.path.map(p => p.y)), settlingOvershoot = 0.01 * scale;
    assert.ok(highest >= lane && highest - lane < settlingOvershoot, label + ": priced at " + (lane / scale) + " m, flown at " + (highest / scale) + " m");
    assert.ok(Math.abs(quote.climb - (lane - from.y) / scale) < 1e-9, label + ": quoted climb " + quote.climb + " m");
    assert.deepEqual(quote.path.at(-1), {x: to.x, y: to.y, z: to.z});
  }
});

test("from a right angle up, a corner is taken no faster than braking stops the whole overshoot within the same drift allowance, and gentler corners allow more speed", () => {
  const motion = motionOf({site: {kind: "valley"}}), turnOf = degrees => Math.cos(degrees * Math.PI / 180);
  const [right, sharp, back, gentle] = [90, 135, 180, 45].map(degrees => cornerSpeed(motion, turnOf(degrees)));
  const overshoot = speed => speed * speed / (2 * motion.braking);
  assert.ok(overshoot(sharp) <= overshoot(right) + 1e-9 && overshoot(back) <= overshoot(right) + 1e-9, [right, sharp, back].join(" "));
  const matrice350TopSpeed = 23, fastest = {...motion, cruise: matrice350TopSpeed};
  for (const degrees of [100, 120, 135, 150, 180]) assert.ok(overshoot(cornerSpeed(fastest, turnOf(degrees))) <= overshoot(cornerSpeed(fastest, turnOf(90))) + 1e-9, degrees + " degrees at top speed");
  const sideways = (gentle * Math.sin(Math.PI / 4)) ** 2 / (2 * motion.braking);
  assert.ok(Math.abs(sideways - overshoot(right)) < 1e-9, "the gentle corner drifts sideways as far as the right angle overshoots");
  assert.ok(gentle > right && right < motion.cruise);
});

test("the energy model prices legs with the same flight limits the planner flies by", () => {
  for (const name of ["cruise", "climb", "descent", "speedUp", "braking"]) assert.equal(FLIGHT_LIMITS[name], droneLimits[name], name);
});

const wallHeight = 100, streetWalls = [[-100, 0, 200, 1, wallHeight], [6.5, 0, 1, 120, wallHeight]];

function streetEndingAtWall(scale) {
  const half = 200 * scale, ceiling = 30 * scale, boxes = streetWalls.map(box => box.map(v => v * scale));
  const site = {kind: "city", extent: [-half, half, -half, half], ceiling, start: [0, 0], seed: 9, zones: [], city: {scale}};
  const height = (x, z) => boxes.reduce((top, [bx, bz, w, d, h]) => Math.abs(x - bx) <= w / 2 && Math.abs(z - bz) <= d / 2 ? Math.max(top, h) : top, 0);
  const safe = (x, y, z) => Math.abs(x) <= half && Math.abs(z) <= half && y >= height(x, z) && y <= ceiling;
  return {site, safe, height, home: {x: 0, y: 10 * scale, z: 0}};
}

test("a drone sent round the end of a long wall turns inside the six metre street that ends at a second wall", () => {
  for (const scale of [1]) for (const end of [[-40, 10, 40], [-120, 10, 4]]) {
    const space = streetEndingAtWall(scale), [from] = placed(scale, [[-120, 10, -4]]), [to] = placed(scale, [end]);
    const plan = routeFleet(space, [from], [to]), paths = tracked(plan);
    const farthest = Math.max(...paths[0].map(p => p[0])) / scale;
    assert.ok(farthest > 0, "the drone went round the end of the wall");
    assert.ok(farthest < 6, "scale " + scale + ": the drone reached x = " + farthest.toFixed(2) + " m, into the wall at 6 m");
    withinLimits(peaksOf(paths, scale), "scale " + scale);
  }
});

test("a drone turning back with a sliver of sideways drift speeds up toward its goal at the speed-up limit, at full scale and at a quarter", () => {
  const framesInASecond = Math.round(1 / frame);
  for (const scale of [1, 0.25]) {
    const space = flatTown(scale), [from] = placed(scale, [[0, 20, 0]]), [to] = placed(scale, [[-150, 20, 0]]);
    const plan = routeFleet(space, [from], [to], [{x: 7.5 * scale, y: 0, z: 0.02 * scale}]), data = plan.tracks[0].data;
    const westward = n => -data[n * 7 + 3] / scale;
    const reversed = Array.from({length: plan.tracks[0].end}, (_, n) => n).find(n => westward(n) > 0);
    const gained = westward(reversed + framesInASecond) - westward(reversed);
    assert.ok(gained >= 0.95 * droneLimits.speedUp, "scale " + scale + ": gained " + gained.toFixed(2) + " m/s in the first second after turning back, the limit allows " + droneLimits.speedUp);
  }
});
