import test from "node:test";
import assert from "node:assert/strict";
import {rideStep, rideAngles, RIDE} from "../../scripts/pov.js";

const fly = (path, dt = 1 / 60) => path.reduce((rides, pose) => [...rides, rideStep(rides.at(-1), pose, dt)], [{ready: false}]).slice(1);

test("the ride starts on the drone and settles onto a still drone", () => {
  const rides = fly(Array.from({length: 240}, () => ({x: 3, y: 12, z: -4, yaw: 0.7})));
  assert.deepEqual([rides[0].x, rides[0].y, rides[0].z], [3, 12, -4]);
  const last = rides.at(-1);
  assert.ok(Math.abs(last.x - 3) < 1e-6 && Math.abs(last.y - 12) < 1e-6 && Math.abs(last.z + 4) < 1e-6);
  assert.ok(Math.abs(last.heading - 0.7) < 1e-3);
  assert.ok(Math.abs(last.bank) < 1e-6 && Math.abs(last.pitch) < 1e-6);
});

test("a straight cruise faces the travel direction with level wings", () => {
  const rides = fly(Array.from({length: 600}, (_, i) => ({x: i * 5 / 60, y: 20, z: 0, yaw: 2})));
  const last = rides.at(-1);
  assert.ok(Math.abs(last.heading) < 1e-3, "heading " + last.heading);
  assert.ok(Math.abs(last.speed - 5) < 0.05, "speed " + last.speed);
  assert.ok(Math.abs(last.bank) < 1e-3, "bank " + last.bank);
});

test("a turn banks gently into the turn and never past 12 degrees", () => {
  const radius = 8, speed = 5, rate = speed / radius;
  const rides = fly(Array.from({length: 900}, (_, i) => {
    const angle = rate * i / 60;
    return {x: radius * Math.sin(angle), y: 20, z: radius * (1 - Math.cos(angle)), yaw: angle};
  }));
  const settled = rides.slice(300);
  assert.ok(settled.every(r => r.bank > 0.05), "banks one way while turning toward +z");
  const steps = rides.slice(1).map((r, i) => Math.abs(r.bank - rides[i].bank));
  assert.ok(Math.max(...steps) < 0.01, "roll eases in, largest step " + Math.max(...steps));
  assert.ok(settled.every(r => Math.abs(r.bank) <= RIDE.maxBank + 1e-9));
  assert.ok(RIDE.maxBank <= 12 * Math.PI / 180);
  const expected = RIDE.maxBank * Math.tanh(Math.atan(speed * rate / RIDE.gravity) / RIDE.maxBank);
  assert.ok(Math.abs(settled.at(-1).bank - expected) < 0.02, "bank " + settled.at(-1).bank + " expected " + expected);
});

test("a stepped fleet track does not shake the view", () => {
  const steps = Array.from({length: 600}, (_, i) => ({x: Math.floor(i / 4) * 4 * 5 / 60, y: 15, z: 0, yaw: 0}));
  const rides = fly(steps).slice(120);
  const jumps = rides.slice(1).map((r, i) => Math.abs(r.x - rides[i].x));
  const ideal = 5 / 60;
  assert.ok(Math.max(...jumps) < ideal * 1.6, "largest frame step " + Math.max(...jumps) + " against " + ideal);
  assert.ok(rides.every(r => Math.abs(r.bank) < 1e-3 && Math.abs(r.heading) < 1e-3));
});

test("angles face the heading, keep the look offset and roll right in a right turn", () => {
  const angles = rideAngles({heading: 0, bank: 0.1, pitch: -0.05}, 0.3, 0.2);
  assert.ok(Math.abs(angles.yaw - (-Math.PI / 2 + 0.3)) < 1e-12);
  assert.ok(Math.abs(angles.pitch - 0.15) < 1e-12);
  const facing = rideAngles({heading: 0, bank: 0.3, pitch: 0}, 0, 0);
  const [sy, cy, sr, cr] = [Math.sin(facing.yaw), Math.cos(facing.yaw), Math.sin(facing.roll), Math.cos(facing.roll)];
  const forward = [-sy, 0, -cy], up = [-sr * cy, cr, sr * sy];
  assert.ok(Math.abs(forward[0] - 1) < 1e-12 && Math.abs(forward[2]) < 1e-12, "faces east at heading 0");
  assert.ok(up[2] > 0.2, "up leans toward south, the inside of a right turn when flying east");
});
