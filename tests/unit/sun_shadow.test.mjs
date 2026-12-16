import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "../../data/robots-10/three.module.min.js";
import {cityShadowChunk, cityShadowFunctions, installCityShadow, CITY_SHADOW, farWindow, groundFocus, snapToTexels, shadowSchedule, freshSchedule, isCityCaster, cityCasters, createCityShadow} from "../../scripts/sun_shadow.js";

const chunk = THREE.ShaderChunk.lights_fragment_begin;
const unroll = (source, count) => source.replace(/#pragma unroll_loop_start\s+for \( int i = 0; i < NUM_DIR_LIGHTS; i \+\+ \) \{([\s\S]*?)\}\s+#pragma unroll_loop_end/, (all, body) => Array.from({length: count}, (_, k) => body.replace(/\[ i \]/g, "[ " + k + " ]").replace(/UNROLLED_LOOP_INDEX/g, String(k))).join("\n"));
const truth = (expression, defines) => {
  const named = expression.replace(/defined\s*\(\s*(\w+)\s*\)/g, (m, name) => String(name in defines));
  const scope = new Proxy(defines, {has: () => true, get: (target, key) => key === Symbol.unscopables ? undefined : target[key] ?? 0});
  return Boolean(Function("scope", "with (scope) { return (" + named + "); }")(scope));
};
const active = (source, defines) => {
  const kept = [], frames = [];
  const on = () => frames.every(frame => frame.value);
  const open = (cond) => { const parent = on(); frames.push({parent, taken: parent && cond, value: parent && cond}); };
  for (const line of source.split("\n")) {
    const text = line.trim();
    if (text.startsWith("#ifdef ")) { open(text.slice(7).trim() in defines); continue; }
    if (text.startsWith("#ifndef ")) { open(!(text.slice(8).trim() in defines)); continue; }
    if (text.startsWith("#if ")) { open(on() && truth(text.slice(4), defines)); continue; }
    if (text.startsWith("#elif ")) { const frame = frames.at(-1); frame.value = frame.parent && !frame.taken && truth(text.slice(6), defines); frame.taken ||= frame.value; continue; }
    if (text.startsWith("#else")) { const frame = frames.at(-1); frame.value = frame.parent && !frame.taken; frame.taken = true; continue; }
    if (text.startsWith("#endif")) { frames.pop(); continue; }
    if (on() && text) kept.push(text);
  }
  return kept.join("\n");
};
const directional = source => source.slice(source.indexOf("#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )"), source.indexOf("#if ( NUM_RECT_AREA_LIGHTS > 0 )"));
const LIGHTS = count => ({NUM_DIR_LIGHTS: count, NUM_DIR_LIGHT_SHADOWS: count, USE_SHADOWMAP: 1, RE_Direct: 1});

test("the patch darkens the sun by the nearer of its two shadows and leaves the black far light out of the lighting", () => {
  const patched = cityShadowChunk(chunk);
  assert.equal(typeof patched, "string");
  const two = active(unroll(directional(patched), 2), LIGHTS(2));
  assert.equal((two.match(/getShadow\( directionalShadowMap\[ 0 \]/g) ?? []).length, 1);
  assert.equal((two.match(/getShadow\( directionalShadowMap\[ 1 \]/g) ?? []).length, 0);
  assert.equal((two.match(/cityFarShadow\( directionalShadowMap\[ 1 \]/g) ?? []).length, 1);
  assert.match(two, /min\(/);
  assert.equal((two.match(/directionalLights\[ 1 \]/g) ?? []).length, 0);
  assert.equal((two.match(/RE_Direct\( directLight/g) ?? []).length >= 1, true);
});

const pars = THREE.ShaderChunk.shadowmap_pars_fragment;
const SHADOWS = (count, filter) => ({USE_SHADOWMAP: 1, NUM_DIR_LIGHT_SHADOWS: count, [filter]: 1});

test("the far map is read with four taps whatever soft filter the near map uses, and only when there is a far map", () => {
  const patched = cityShadowFunctions(pars);
  assert.equal(typeof patched, "string");
  for (const filter of ["SHADOWMAP_TYPE_PCF_SOFT", "SHADOWMAP_TYPE_PCF", "SHADOWMAP_TYPE_BASIC"]) {
    const two = active(patched, SHADOWS(2, filter)), start = two.indexOf("float cityFarShadow(");
    assert.ok(start > two.indexOf("float texture2DCompare("), filter);
    assert.equal(two.split("float cityFarShadow(").length, 2, filter);
    const body = two.slice(start, two.indexOf("return mix(", start));
    assert.equal((body.match(/texture2DCompare\(/g) ?? []).length, 4, filter);
    assert.equal(active(patched, SHADOWS(1, filter)), active(pars, SHADOWS(1, filter)), filter);
  }
  assert.equal(cityShadowFunctions("void main() {}"), null);
  assert.equal(cityShadowFunctions(patched), patched);
});

test("installing patches both shader chunks or neither", () => {
  const broken = {ShaderChunk: {lights_fragment_begin: chunk, shadowmap_pars_fragment: "void main() {}"}};
  assert.equal(installCityShadow(broken), false);
  assert.equal(broken.ShaderChunk.lights_fragment_begin, chunk);
  const sound = {ShaderChunk: {lights_fragment_begin: chunk, shadowmap_pars_fragment: pars}};
  assert.equal(installCityShadow(sound), true);
  assert.equal(sound.ShaderChunk.lights_fragment_begin, cityShadowChunk(chunk));
  assert.equal(sound.ShaderChunk.shadowmap_pars_fragment, cityShadowFunctions(pars));
});

test("with one shadowed sun the patched chunk lights exactly as three's own", () => {
  for (const count of [0, 1]) {
    const defines = {...LIGHTS(1), NUM_DIR_LIGHT_SHADOWS: count};
    assert.equal(active(unroll(directional(cityShadowChunk(chunk)), 1), defines).replace(/\s+/g, " "), active(unroll(directional(chunk), 1), defines).replace(/\s+/g, " "));
  }
  assert.equal(cityShadowChunk(chunk).replace(directional(cityShadowChunk(chunk)), ""), chunk.replace(directional(chunk), ""));
});

test("the patch refuses a chunk it does not recognise and does not patch twice", () => {
  assert.equal(cityShadowChunk("void main() {}"), null);
  const once = cityShadowChunk(chunk);
  assert.equal(cityShadowChunk(once), once);
});

test("the far window grows with quality and keeps texels under a metre at city scale", () => {
  for (const quality of ["low", "medium", "high"]) {
    const {size, map} = farWindow(quality);
    assert.ok(size / map * 4 < 0.7, quality);
  }
  assert.ok(farWindow("high").size > farWindow("medium").size && farWindow("medium").size > farWindow("low").size);
  assert.deepEqual(farWindow("unknown"), farWindow("medium"));
  assert.equal(CITY_SHADOW.reach * Math.sin(Math.PI / 12) > 110, true);
});

test("the far window is centred where the camera looks at the ground, never further than its reach", () => {
  const down = groundFocus({x: 10, y: 50, z: 0}, {x: 0, y: -1, z: 0}, 300);
  assert.deepEqual([down.x, down.z], [10, 0]);
  const slant = groundFocus({x: 0, y: 50, z: 0}, {x: Math.SQRT1_2, y: -Math.SQRT1_2, z: 0}, 300);
  assert.ok(Math.abs(slant.x - 50) < 1e-9 && Math.abs(slant.z) < 1e-9);
  const level = groundFocus({x: 0, y: 2, z: 0}, {x: 0, y: 0, z: -1}, 300);
  assert.ok(Math.abs(level.z + 300) < 1e-9);
  const skyward = groundFocus({x: 5, y: 2, z: 5}, {x: 0, y: 1, z: 0}, 300);
  assert.deepEqual([skyward.x, skyward.z], [5, 5]);
});

test("snapping moves the window by whole texels in the light's own plane so shadows hold still", () => {
  const sun = new THREE.Vector3(-0.5, 0.6, 0.4).normalize(), texel = 0.25;
  const a = snapToTexels({x: 10.01, y: 0, z: 5.02}, sun, texel), b = snapToTexels({x: 10.02, y: 0, z: 5.03}, sun, texel);
  const apart = new THREE.Vector3(a.x - b.x, a.y - b.y, a.z - b.z);
  assert.ok(apart.clone().cross(sun).length() < 1e-9, "two points in one texel snap to one ray along the sun");
  const raw = new THREE.Vector3(10.01, 0, 5.02), snapped = new THREE.Vector3(a.x, a.y, a.z);
  const offset = snapped.clone().sub(raw);
  assert.ok(Math.abs(offset.dot(sun)) < 1e-9);
  assert.ok(offset.length() <= texel * Math.SQRT1_2 + 1e-9);
  const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), sun).normalize();
  const moved = snapToTexels({x: a.x + right.x * texel, y: a.y + right.y * texel, z: a.z + right.z * texel}, sun, texel);
  assert.ok(Math.abs(new THREE.Vector3(moved.x, moved.y, moved.z).sub(snapped).length() - texel) < 1e-6);
});

test("the far map refreshes when the sun turns, the view moves or tiles change, at most once a second, never at night", () => {
  const sun = [0.5, 0.6, 0.4], centre = {x: 0, z: 0}, inputs = (extra = {}) => ({now: 0, sun, centre, tiles: 1, daylight: 1, nearWanted: false, window: 640, ...extra});
  let state = freshSchedule();
  let step = shadowSchedule(state, inputs());
  assert.equal(step.far, true);
  state = step.state;
  assert.equal(shadowSchedule(state, inputs({now: 5000})).far, false);
  assert.equal(shadowSchedule(state, inputs({now: 500, centre: {x: 100, z: 0}})).far, false);
  assert.equal(shadowSchedule(state, inputs({now: 1200, centre: {x: 100, z: 0}})).far, true);
  assert.equal(shadowSchedule(state, inputs({now: 1200, centre: {x: 30, z: 0}})).far, false);
  assert.equal(shadowSchedule(state, inputs({now: 1200, tiles: 2})).far, true);
  const turned = [Math.cos(0.01) * 0.5 - Math.sin(0.01) * 0.4, 0.6, Math.sin(0.01) * 0.5 + Math.cos(0.01) * 0.4];
  assert.equal(shadowSchedule(state, inputs({now: 1200, sun: turned})).far, true);
  assert.equal(shadowSchedule(state, inputs({now: 1200, sun: turned, daylight: 0})).far, false);
});

test("a frame never renders both maps: the near map waits one frame when the far map refreshes", () => {
  const inputs = extra => ({now: 0, sun: [0.5, 0.6, 0.4], centre: {x: 0, z: 0}, tiles: 1, daylight: 1, window: 640, ...extra});
  let step = shadowSchedule(freshSchedule(), inputs({nearWanted: true}));
  assert.deepEqual([step.far, step.near], [true, false]);
  step = shadowSchedule(step.state, inputs({now: 16, nearWanted: false}));
  assert.deepEqual([step.far, step.near], [false, true]);
  step = shadowSchedule(step.state, inputs({now: 32, nearWanted: false}));
  assert.deepEqual([step.far, step.near], [false, false]);
  for (let k = 0, state = step.state; k < 600; k++) {
    const next = shadowSchedule(state, inputs({now: 48 + 16 * k, nearWanted: true, centre: {x: k, z: 0}, sun: [0.5, 0.6, 0.4 + k * 1e-3]}));
    assert.ok(!(next.far && next.near));
    state = next.state;
  }
});

test("only city buildings and tiles are made to cast, never ground, water or roads", () => {
  const mesh = (name, role) => ({isMesh: true, name, userData: {role}});
  assert.equal(isCityCaster(mesh("City buildings brick 12", "wall")), true);
  assert.equal(isCityCaster(mesh("City elevated rail", "wall")), true);
  assert.equal(isCityCaster(mesh("City ground", "floor")), false);
  assert.equal(isCityCaster(mesh("City water", "floor")), false);
  assert.equal(isCityCaster({isMesh: false, name: "City buildings", userData: {role: "wall"}}), false);
  assert.equal(isCityCaster(mesh("Drone 3", "wall")), false);
});

test("buildings cast only into the far map, so the sharp near map never pays for the city", () => {
  const scene = new THREE.Scene(), sun = new THREE.DirectionalLight(0xffffff, 2), renderer = {shadowMap: {needsUpdate: false}};
  sun.castShadow = true;
  sun.position.set(-30, 40, 20);
  scene.add(sun, sun.target);
  const tower = Object.assign(new THREE.Mesh(), {name: "City buildings solid 0:0"}), road = Object.assign(new THREE.Mesh(), {name: "City roads"});
  tower.userData.role = "wall";
  road.userData.role = "floor";
  scene.add(tower, road);
  const casters = cityCasters(scene);
  assert.deepEqual(casters, [tower]);
  const city = createCityShadow(THREE, {renderer, scene, sun, quality: "high"});
  const camera = new THREE.PerspectiveCamera(50, 1.5, 0.3, 2000);
  camera.position.set(0, 80, 80);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const frames = [];
  for (let k = 0; k < 8; k++) {
    renderer.shadowMap.needsUpdate = true;
    const step = city.step({now: k * 400, camera, daylight: 1, tiles: k < 4 ? 1 : 2, casters});
    frames.push([step.far, step.near, tower.castShadow, sun.shadow.needsUpdate, city.light.shadow.needsUpdate, renderer.shadowMap.needsUpdate]);
  }
  for (const [far, near, casts, sunNeeds, farNeeds, any] of frames) {
    assert.equal(casts, far);
    assert.equal(farNeeds, far);
    assert.equal(sunNeeds, near);
    assert.equal(any, far || near);
  }
  assert.ok(frames.some(f => f[0]) && frames.some(f => f[1]));
  assert.equal(createCityShadow(THREE, {renderer, scene, sun, quality: "high"}), null);
  city.dispose();
  assert.equal(tower.castShadow, false);
  assert.equal(sun.shadow.autoUpdate, true);
  assert.equal(scene.children.includes(city.light), false);
});
