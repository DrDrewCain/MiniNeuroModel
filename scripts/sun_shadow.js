export const CITY_SHADOW = Object.freeze({
  low: {size: 320, map: 2048}, medium: {size: 480, map: 3072}, high: {size: 640, map: 4096},
  reach: 450, every: 1000, turn: 0.2 * Math.PI / 180, moveShare: 1 / 16, normalBias: 0.2, bias: -0.0005
});

const BODY_START = "\t\tdirectionalLight = directionalLights[ i ];";
const SHADOW_LINE = "\t\tdirectLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;";
const BODY_END = "\t\tRE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );\n\t}\n\t#pragma unroll_loop_end\n#endif\n#if ( NUM_RECT_AREA_LIGHTS > 0 )";
const FAR_SHADOW = "cityFarShadow( directionalShadowMap[ 1 ], directionalLightShadows[ 1 ].shadowMapSize, directionalLightShadows[ 1 ].shadowIntensity, directionalLightShadows[ 1 ].shadowBias, vDirectionalShadowCoord[ 1 ] )";
const FUNCTIONS_ANCHOR = "float getShadow( sampler2D shadowMap, vec2 shadowMapSize, float shadowIntensity";
const FAR_FUNCTION = [
  "#if NUM_DIR_LIGHT_SHADOWS > 1",
  "\tfloat cityFarShadow( sampler2D shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, vec4 shadowCoord ) {",
  "\t\tshadowCoord.xyz /= shadowCoord.w;",
  "\t\tshadowCoord.z += shadowBias;",
  "\t\tif ( shadowCoord.x < 0.0 || shadowCoord.x > 1.0 || shadowCoord.y < 0.0 || shadowCoord.y > 1.0 || shadowCoord.z > 1.0 ) return 1.0;",
  "\t\tvec2 offset = 0.5 / shadowMapSize;",
  "\t\tfloat shadow = 0.25 * ( texture2DCompare( shadowMap, shadowCoord.xy - offset, shadowCoord.z ) + texture2DCompare( shadowMap, shadowCoord.xy + offset, shadowCoord.z ) + texture2DCompare( shadowMap, shadowCoord.xy + vec2( offset.x, - offset.y ), shadowCoord.z ) + texture2DCompare( shadowMap, shadowCoord.xy + vec2( - offset.x, offset.y ), shadowCoord.z ) );",
  "\t\treturn mix( 1.0, shadow, shadowIntensity );",
  "\t}",
  "#endif",
  ""
].join("\n");
const SKIP = "\t\t#if !( defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 1 && UNROLLED_LOOP_INDEX == 1 )";
const SHADOW_BOTH = "\t\t#if NUM_DIR_LIGHT_SHADOWS > 1 && UNROLLED_LOOP_INDEX == 0\n" +
  "\t\tdirectLight.color *= ( directLight.visible && receiveShadow ) ? min( getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ), " + FAR_SHADOW + " ) : 1.0;\n" +
  "\t\t#else\n" + SHADOW_LINE + "\n\t\t#endif";

export function cityShadowChunk(chunk) {
  if (chunk.includes(FAR_SHADOW)) return chunk;
  if ([BODY_START, SHADOW_LINE, BODY_END].some(part => chunk.split(part).length !== 2)) return null;
  return chunk.replace(BODY_START, SKIP + "\n" + BODY_START).replace(SHADOW_LINE, SHADOW_BOTH).replace(BODY_END, BODY_END.replace("reflectedLight );\n", "reflectedLight );\n\t\t#endif\n"));
}

export function cityShadowFunctions(chunk) {
  if (chunk.includes("float cityFarShadow(")) return chunk;
  if (chunk.split(FUNCTIONS_ANCHOR).length !== 2) return null;
  return chunk.replace(FUNCTIONS_ANCHOR, FAR_FUNCTION + "\t" + FUNCTIONS_ANCHOR);
}

export function installCityShadow(T) {
  const lights = cityShadowChunk(T.ShaderChunk.lights_fragment_begin), functions = cityShadowFunctions(T.ShaderChunk.shadowmap_pars_fragment);
  if (lights === null || functions === null) return false;
  T.ShaderChunk.lights_fragment_begin = lights;
  T.ShaderChunk.shadowmap_pars_fragment = functions;
  return true;
}

export const farWindow = quality => CITY_SHADOW[quality]?.size ? CITY_SHADOW[quality] : CITY_SHADOW.medium;

export function groundFocus(position, direction, reach) {
  const flat = Math.hypot(direction.x, direction.z);
  if (direction.y < -1e-6) {
    const t = -position.y / direction.y;
    if (t * flat <= reach) return {x: position.x + direction.x * t, z: position.z + direction.z * t};
  }
  if (flat < 1e-9) return {x: position.x, z: position.z};
  return {x: position.x + direction.x / flat * reach, z: position.z + direction.z / flat * reach};
}

const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const unit = v => { const n = Math.hypot(v.x, v.y, v.z); return {x: v.x / n, y: v.y / n, z: v.z / n}; };
const cross = (a, b) => ({x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x});

function lightBasis(sun) {
  const toward = unit(sun), side = cross({x: 0, y: 1, z: 0}, toward);
  const right = Math.hypot(side.x, side.y, side.z) < 1e-9 ? {x: 1, y: 0, z: 0} : unit(side);
  return {toward, right, up: cross(toward, right)};
}

export function snapToTexels(centre, sun, texel) {
  const {toward, right, up} = lightBasis(sun), point = {x: centre.x, y: centre.y ?? 0, z: centre.z};
  const r = Math.round(dot(point, right) / texel) * texel, u = Math.round(dot(point, up) / texel) * texel, d = dot(point, toward);
  return {x: right.x * r + up.x * u + toward.x * d, y: right.y * r + up.y * u + toward.y * d, z: right.z * r + up.z * u + toward.z * d};
}

export const freshSchedule = () => ({at: -Infinity, sun: null, centre: null, tiles: null, owed: false});

const turnedBy = (a, b) => Math.acos(Math.min(1, Math.max(-1, dot(unit(a), unit(b)))));
const asVector = v => Array.isArray(v) ? {x: v[0], y: v[1], z: v[2]} : v;

function changed(state, {sun, centre, tiles, window}) {
  if (state.sun === null || tiles !== state.tiles) return true;
  if (turnedBy(asVector(sun), asVector(state.sun)) > CITY_SHADOW.turn) return true;
  return Math.hypot(centre.x - state.centre.x, centre.z - state.centre.z) > window * CITY_SHADOW.moveShare;
}

export function shadowSchedule(state, inputs) {
  const owed = state.owed || Boolean(inputs.nearWanted);
  const far = inputs.daylight > 0 && inputs.now - state.at >= CITY_SHADOW.every && changed(state, inputs);
  if (far) return {far: true, near: false, state: {at: inputs.now, sun: inputs.sun, centre: {...inputs.centre}, tiles: inputs.tiles, owed}};
  return {far: false, near: owed, state: {...state, owed: false}};
}

export const isCityCaster = object => Boolean(object?.isMesh) && /^City /.test(object.name ?? "") && object.userData?.role === "wall";

export function cityCasters(root) {
  const found = [];
  root.traverse(object => { if (isCityCaster(object)) found.push(object); });
  return found;
}

function shadowedSuns(scene) {
  const found = [];
  scene.traverse(object => { if (object.isDirectionalLight && object.castShadow) found.push(object); });
  return found;
}

function sizeFarMap(far, window) {
  Object.assign(far.shadow.camera, {left: -window.size / 2, right: window.size / 2, top: window.size / 2, bottom: -window.size / 2, near: 1, far: 2 * CITY_SHADOW.reach});
  far.shadow.camera.updateProjectionMatrix();
  if (far.shadow.mapSize.x === window.map) return;
  far.shadow.mapSize.set(window.map, window.map);
  far.shadow.map?.dispose();
  far.shadow.map = null;
}

export function createCityShadow(T, {renderer, scene, sun, quality = "high"}) {
  const others = shadowedSuns(scene);
  if (others.length !== 1 || others[0] !== sun) return null;
  const far = new T.DirectionalLight(0x000000, 0), look = new T.Vector3();
  let window = farWindow(quality), schedule = freshSchedule(), casting = [];
  Object.assign(far, {castShadow: true, name: "City sun shadow"});
  Object.assign(far.shadow, {autoUpdate: false, normalBias: CITY_SHADOW.normalBias, bias: CITY_SHADOW.bias});
  sizeFarMap(far, window);
  scene.add(far, far.target);

  function aim(centre, toward) {
    far.target.position.set(centre.x, centre.y, centre.z);
    far.position.set(centre.x + toward.x * CITY_SHADOW.reach, centre.y + toward.y * CITY_SHADOW.reach, centre.z + toward.z * CITY_SHADOW.reach);
    far.target.updateMatrixWorld();
    far.updateMatrixWorld();
  }

  function cast(list, on) {
    for (const mesh of casting) if (!list.includes(mesh)) mesh.castShadow = false;
    for (const mesh of list) mesh.castShadow = on;
    casting = list;
  }

  function step({now, camera, daylight, tiles, casters = casting}) {
    const toward = unit(sun.position.clone().sub(sun.target.position));
    const centre = groundFocus(camera.position, camera.getWorldDirection(look), window.size / 2);
    const next = shadowSchedule(schedule, {now, sun: toward, centre, tiles, daylight, nearWanted: renderer.shadowMap.needsUpdate, window: window.size});
    schedule = next.state;
    if (next.far) aim(snapToTexels(centre, toward, window.size / window.map), toward);
    cast(casters, next.far);
    far.shadow.needsUpdate = next.far;
    sun.shadow.autoUpdate = false;
    sun.shadow.needsUpdate = next.near;
    renderer.shadowMap.needsUpdate = next.far || next.near;
    return next;
  }

  function setQuality(next) {
    window = farWindow(next);
    sizeFarMap(far, window);
    schedule = freshSchedule();
  }

  function dispose() {
    cast([], false);
    scene.remove(far, far.target);
    far.shadow.map?.dispose();
    far.dispose();
    sun.shadow.autoUpdate = true;
    renderer.shadowMap.needsUpdate = true;
  }

  return {step, setQuality, dispose, light: far, get window() { return window; }};
}
