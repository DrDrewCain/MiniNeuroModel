export const TICK_SECONDS = 0.125;
export const DAY_SECONDS = 720;
export const SKY_RATE = 86400 / DAY_SECONDS;
export const FOG = Object.freeze({top: 3, soft: 2, clearAir: 0.0016, peak: 0.32});
export const CONDITIONS = Object.freeze(["clear", "overcast", "rain", "fog", "wind", "snow"]);
export const READ_HEIGHT = 1.26;
export const CAMERA = Object.freeze({label: 0.34, fov: 60, rows: 96, minWidth: 13});

export const skyUniforms = Object.freeze({
  skyNight: {value: 0},
  skyWet: {value: 0},
  skyFog: {value: 0},
  skyCloud: {value: 0},
  skySun: {value: new Float32Array([0.32, 0.86, 0.4])},
  skyWind: {value: new Float32Array([0, 0])},
  skySnow: {value: 0},
  skyDrift: {value: new Float32Array([0, 0])},
});

export const SKY_COLOURS = Object.freeze({
  windowWarm: [1, 0.62, 0.3], windowOffice: [1, 0.83, 0.6], windowCool: [0.8, 0.87, 1],
  lampSodium: [1, 0.52, 0.17], lampWhite: [1, 0.9, 0.74], headlight: [1, 0.93, 0.78], taillight: [0.9, 0.1, 0.03],
  rain: [0.52, 0.57, 0.64], snow: [0.86, 0.89, 0.93], lightning: [0.86, 0.9, 1], stars: [0.86, 0.89, 1], sunDisc: [1, 0.9, 0.72],
  zenithDay: [0.18, 0.34, 0.74], horizonDay: [0.64, 0.75, 0.88], zenithOvercast: [0.46, 0.5, 0.56], horizonOvercast: [0.66, 0.69, 0.73],
  zenithNight: [0.005, 0.008, 0.024], horizonNight: [0.028, 0.036, 0.062], dusk: [1, 0.5, 0.26], fogDay: [0.7, 0.72, 0.75],
});

const RAD = Math.PI / 180;
const TAU = Math.PI * 2;
const MINUTE = 60000;
const HOUR = 3600000;
const HALF_DAY = 43200000;
const clamp01 = v => Math.min(1, Math.max(0, v));
const mix = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, v) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };

function mix32(x) {
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
  return (x ^ (x >>> 16)) >>> 0;
}

function hashOf(...parts) {
  let h = 0x2545f491;
  for (const part of parts) {
    if (typeof part === "string") {
      for (let i = 0; i < part.length; i++) h = mix32(h ^ (part.charCodeAt(i) + 0x100));
      continue;
    }
    const v = Math.floor(part);
    h = mix32(h ^ (v >>> 0));
    h = mix32(h ^ (Math.floor(v / 4294967296) >>> 0) ^ 0x9e3779b9);
  }
  return h;
}

function randomFrom(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function noise(seed, x) {
  const i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f);
  return mix(hashOf(seed, i) / 4294967296, hashOf(seed, i + 1) / 4294967296, u);
}

export function solarPosition(lat, lon, ms) {
  const n = ms / 86400000 + 2440587.5 - 2451545;
  const meanLongitude = (280.46 + 0.9856474 * n) % 360;
  const anomaly = ((357.528 + 0.9856003 * n) % 360) * RAD;
  const ecliptic = (meanLongitude + 1.915 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly)) * RAD;
  const obliquity = (23.439 - 0.0000004 * n) * RAD;
  const ascension = Math.atan2(Math.cos(obliquity) * Math.sin(ecliptic), Math.cos(ecliptic));
  const declination = Math.asin(Math.sin(obliquity) * Math.sin(ecliptic));
  const sidereal = ((18.697374558 + 24.06570982441908 * n) % 24) * 15 * RAD;
  const hour = sidereal + lon * RAD - ascension;
  const phi = lat * RAD;
  const elevation = Math.asin(Math.sin(phi) * Math.sin(declination) + Math.cos(phi) * Math.cos(declination) * Math.cos(hour));
  const azimuth = Math.atan2(-Math.sin(hour) * Math.cos(declination), Math.sin(declination) * Math.cos(phi) - Math.cos(declination) * Math.sin(phi) * Math.cos(hour));
  return {elevation, azimuth: ((azimuth % TAU) + TAU) % TAU};
}

export function sunVector({elevation, azimuth}) {
  const flat = Math.cos(elevation);
  return [Math.sin(azimuth) * flat, Math.sin(elevation), -Math.cos(azimuth) * flat];
}

export function snowPlausible(lat, ms) {
  const month = new Date(ms).getUTCMonth(), north = lat >= 0, size = Math.abs(lat);
  const winter = north ? [11, 0, 1] : [5, 6, 7];
  const shoulder = north ? [10, 2, 3] : [4, 8, 9];
  if (size >= 60) return !(north ? [6, 7] : [0, 1]).includes(month);
  if (size >= 45) return winter.includes(month) || shoulder.slice(0, 2).includes(month);
  if (size >= 35) return winter.includes(month);
  return false;
}

export function conditionsFor(lat, ms) {
  return snowPlausible(lat, ms) ? [...CONDITIONS] : CONDITIONS.filter(name => name !== "snow");
}

function shuffled(seed, lat, index) {
  const names = conditionsFor(lat, index * HALF_DAY + HALF_DAY / 2);
  const random = randomFrom(hashOf(seed, index, "weather-deck"));
  for (let i = names.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [names[i], names[j]] = [names[j], names[i]];
  }
  return {names, random};
}

function deck(seed, lat, index) {
  const {names, random} = shuffled(seed, lat, index);
  if (names[0] === shuffled(seed, lat, index - 1).names.at(-1)) [names[0], names[1]] = [names[1], names[0]];
  const weights = names.map(() => 0.8 + 0.4 * random());
  const total = weights.reduce((s, w) => s + w, 0);
  let start = index * HALF_DAY;
  return names.map((name, i) => {
    const span = HALF_DAY * weights[i] / total;
    const segment = {name, start, end: start + span, peak: 0.6 + 0.4 * random()};
    start += span;
    return segment;
  });
}

const AIR = Object.freeze({
  calm: {cloud: 0.35, fog: 0, rain: 0, snow: 0, wind: 0.5},
  clear: {cloud: 0.04, fog: 0, rain: 0, snow: 0, wind: 0.35},
  overcast: {cloud: 1, fog: 0.08, rain: 0, snow: 0, wind: 0.9},
  rain: {cloud: 1, fog: 0.12, rain: 1, snow: 0, wind: 1.3},
  fog: {cloud: 0.6, fog: 1, rain: 0, snow: 0, wind: 0.08},
  wind: {cloud: 0.45, fog: 0, rain: 0, snow: 0, wind: 3},
  snow: {cloud: 1, fog: 0.2, rain: 0, snow: 1, wind: 0.8},
});
const RAMP = 0.25;

export function weatherAt(seed, lat, ms) {
  const segment = deck(seed, lat, Math.floor(ms / HALF_DAY)).find(s => ms < s.end) ?? null;
  const span = segment ?? {name: "clear", start: ms, end: ms + 1, peak: 0};
  const u = (ms - span.start) / (span.end - span.start);
  const intensity = span.peak * smooth(0, RAMP, u) * smooth(0, RAMP, 1 - u);
  const air = AIR[span.name], calm = AIR.calm;
  const blend = key => mix(calm[key], air[key], intensity);
  const angle = TAU * 1.3 * noise(hashOf(seed, "wind-direction"), ms / (8 * HOUR));
  const speed = blend("wind") * (0.8 + 0.4 * noise(hashOf(seed, "wind-gust"), ms / (1.5 * HOUR)));
  return {condition: span.name, intensity, cloud: blend("cloud"), fog: blend("fog"), rain: blend("rain"), snow: blend("snow"),
    wind: [Math.cos(angle) * speed, Math.sin(angle) * speed]};
}

function ground(seed, lat, ms) {
  const step = 15 * MINUTE;
  let wet = 0, cover = 0;
  for (let i = 0; i < 40; i++) {
    const w = weatherAt(seed, lat, ms - i * step);
    wet += (w.rain + 0.4 * w.snow) * Math.exp(-i * step / (2.5 * HOUR));
    cover += w.snow * Math.exp(-i * step / (5 * HOUR));
  }
  return {wet: clamp01(wet * step / (1.2 * HOUR)), snowCover: clamp01(cover * step / (2 * HOUR))};
}

function strike(seed, ms, rain) {
  if (rain < 0.6) return 0;
  const period = 5 * SKY_RATE * 1000, k = Math.floor(ms / period);
  const random = randomFrom(hashOf(seed, k, "lightning"));
  if (random() > (rain - 0.6) * 1.6) return 0;
  const at = k * period + random() * period * 0.8, age = (ms - at) / (SKY_RATE * 1000);
  return age < 0 ? 0 : Math.exp(-age / 0.12) * (0.7 + 0.3 * random());
}

export const fogFor = ({fog, rain, snow}) => 0.012 + FOG.peak * fog + 0.13 * rain + 0.11 * snow;

function layer(y) {
  const low = FOG.top - FOG.soft / 2, high = FOG.top + FOG.soft / 2;
  const ramp = Math.min(Math.max(y, low), high) - low;
  return Math.min(y, low) + ramp - ramp * ramp / (2 * (high - low));
}

const profile = y => clamp01((FOG.top + FOG.soft / 2 - y) / FOG.soft);

export function fogDepth(density, y0, y1, length) {
  const dy = y1 - y0;
  const mean = Math.abs(dy) > 0.01 ? (layer(y1) - layer(y0)) / dy : profile((y0 + y1) / 2);
  return length * (density * mean + FOG.clearAir);
}

export const visibilityFor = density => 3.912 / (density * profile(1.5) + FOG.clearAir);

export const skyTime = (place, tick) => place.start + tick * TICK_SECONDS * SKY_RATE * 1000;

function localShift(place, ms, hour) {
  const solar = ((ms / HOUR + place.lon / 15) % 24 + 24) % 24;
  return ms + ((hour - solar + 36) % 24 - 12) * HOUR;
}

export function skyState(place, tick, pin = null) {
  const at = skyTime(place, tick);
  const ms = pin?.hour != null ? localShift(place, at, pin.hour) : at;
  const sun = solarPosition(place.lat, place.lon, ms);
  const s = Math.sin(sun.elevation);
  const weather = pin?.condition ? pinned(pin) : weatherAt(place.seed, place.lat, ms);
  const soil = pin?.condition ? {wet: pin.condition === "rain" ? pin.intensity ?? 1 : 0, snowCover: pin.condition === "snow" ? pin.intensity ?? 1 : 0} : ground(place.seed, place.lat, ms);
  const fogDensity = fogFor(weather);
  return {ms, hour: ((ms / HOUR + place.lon / 15) % 24 + 24) % 24, sun: {...sun, dir: sunVector(sun)}, daylight: smooth(-0.1, 0.17, s), night: 1 - smooth(-0.17, 0.03, s), ...weather, ...soil,
    flash: strike(place.seed, ms, weather.rain), fogDensity, visibility: visibilityFor(fogDensity)};
}

function pinned({condition, intensity = 1}) {
  const air = AIR[condition] ?? AIR.clear, calm = AIR.calm;
  const blend = key => mix(calm[key], air[key], intensity);
  return {condition, intensity, cloud: blend("cloud"), fog: blend("fog"), rain: blend("rain"), snow: blend("snow"), wind: [blend("wind"), 0]};
}

const blend3 = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

export function skyColours(state) {
  const C = SKY_COLOURS, s = Math.sin(state.sun.elevation), day = state.daylight, cloud = state.cloud;
  const twilight = smooth(-0.14, -0.01, s) * (1 - smooth(0.04, 0.28, s)) * (1 - 0.8 * cloud);
  const zenith = blend3(C.zenithNight, blend3(C.zenithDay, C.zenithOvercast, cloud), day);
  const horizon = blend3(blend3(C.horizonNight, blend3(C.horizonDay, C.horizonOvercast, cloud), day), C.dusk, twilight * 0.55);
  const level = 0.06 + 0.94 * day;
  const fog = blend3(horizon, C.fogDay.map(v => v * level), clamp01(state.fogDensity * 4));
  return {zenith, horizon, fog, twilight, ground: horizon.map(v => v * 0.55)};
}

export function exposedWeather(state) {
  return {condition: state.condition, intensity: state.intensity, wind: [state.wind[0], state.wind[1]], visibility: state.visibility,
    daylight: state.daylight, wet: state.wet, readingRange: readingRange(state, READ_HEIGHT)};
}

export function windDrift(pose, wind, dt) {
  const shear = (Math.max(pose.y ?? 1, 0.5) / 10) ** (1 / 7);
  return {x: wind[0] * shear * dt, z: wind[1] * shear * dt};
}

export const resolutionLimit = () => CAMERA.label * CAMERA.rows / (CAMERA.minWidth * 2 * Math.tan(CAMERA.fov * RAD / 2));

const lightAt = (state, distance) => {
  const day = state.daylight * (1 - 0.35 * state.cloud);
  return day + (1 - day) / (1 + (distance / 1.1) ** 2);
};

function sightOf(state, cameraY, labelY, distance, swirl, shake) {
  const light = lightAt(state, distance);
  const tau = fogDepth(state.fogDensity, labelY, cameraY, distance) * (1 + 0.15 * swirl * clamp01(state.fogDensity / 0.1));
  const contrast = Math.exp(-tau) * (0.3 + 0.7 * light) * (1 - 0.3 * (1 - light) * shake);
  const grey = 128 + 37 * clamp01(state.daylight);
  const veil = [grey - 3, grey - 1, grey + 2].map(v => Math.min(165, Math.max(120, v)));
  const noise = Math.min(16, 3 + 13 * (1 - light) + 2 * (state.rain + state.snow));
  return {contrast, veil, noise};
}

export function labelSight(state, cameraY, labelY, distance, random) {
  const swirl = 2 * random() - 1, shake = random(), drops = random();
  const sight = sightOf(state, cameraY, labelY, distance, swirl, shake);
  return {...sight, speckle: (0.005 * state.rain + 0.012 * state.snow) * (0.4 + 1.2 * drops)};
}

function readable({contrast: c, veil: [r, g, b], noise: n}) {
  return Math.max(r, g, b) - c * (Math.max(r, g, b) - 5) - n <= 60 && Math.min(r, g, b) + c * (255 - Math.max(r, g, b)) + n > 200 &&
    r * (1 - c) - n < 70 && g + c * (240 - g) + n > 180 && b + c * (255 - b) + n > 190;
}

export function readingRange(state, labelY) {
  const limit = resolutionLimit();
  const best = d => readable(sightOf(state, labelY + d, labelY, d, -1, 0));
  if (best(limit)) return limit;
  if (!best(0.05)) return 0;
  let lo = 0.05, hi = limit;
  for (let i = 0; i < 30; i++) { const mid = (lo + hi) / 2; if (best(mid)) lo = mid; else hi = mid; }
  return lo;
}

export function veilLabel(pixels, width, height, [x, y, w, h], {contrast, veil, noise, speckle}, random) {
  const x0 = Math.max(0, Math.floor(x) - 1), y0 = Math.max(0, Math.floor(y) - 1);
  const x1 = Math.min(width, Math.ceil(x + w) + 1), y1 = Math.min(height, Math.ceil(y + h) + 1);
  const mean = (veil[0] + veil[1] + veil[2]) / 3;
  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      const k = (py * width + px) * 4;
      const drop = random() < speckle;
      const shade = mean + (random() - 0.5) * 20;
      for (let c = 0; c < 3; c++) {
        const base = drop ? Math.min(165, Math.max(120, shade)) : veil[c] + contrast * (pixels[k + c] - veil[c]);
        pixels[k + c] = Math.min(255, Math.max(0, Math.round(base + (2 * random() - 1) * noise)));
      }
    }
  }
  return pixels;
}

const REGION_LATITUDE = Object.freeze({canyon: 36.1, coast: 44.6, camp: 46.8, valley: 45.5, spider: 4.6, fields: 49.4});
const REAL_PLACES = Object.freeze({synevyr: [48.617, 23.683]});
const plainName = text => String(text ?? "").toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

function mappedCentre(source) {
  const match = /bbox=(-?[\d.]+),(-?[\d.]+),(-?[\d.]+),(-?[\d.]+)/.exec(source ?? "");
  if (!match) return null;
  const [west, south, east, north] = match.slice(1).map(Number);
  return [(south + north) / 2, (west + east) / 2];
}

export function placeFor(request, index, offsetMinutes) {
  const meridian = -offsetMinutes / 4;
  if (Object.hasOwn(REAL_PLACES, request.kind)) return {lat: REAL_PLACES[request.kind][0], lon: REAL_PLACES[request.kind][1], source: "mapped lake"};
  if (request.kind !== "city") return {lat: REGION_LATITUDE[request.kind] ?? 45, lon: meridian, source: "assumed meridian"};
  const profile = request.profile ?? {};
  const mapped = mappedCentre(profile.map?.source);
  if (mapped) return {lat: mapped[0], lon: mapped[1], source: "mapped district"};
  const name = plainName(String(request.label ?? "").split(",")[0]);
  const band = Number.isFinite(profile.latitude) ? profile.latitude : null;
  const named = c => [c.name, ...(c.aliases ?? [])].some(alias => plainName(alias) === name);
  const entry = index.find(c => named(c) && (band === null || (c.center[0] >= band - 0.5 && c.center[0] < band + 5.5)));
  if (entry) return {lat: entry.center[0], lon: entry.center[1], source: "city index"};
  return {lat: band === null ? 45 : band + 2.5, lon: meridian, source: "assumed meridian"};
}

export function writeSkyUniforms(state) {
  const u = skyUniforms;
  u.skyNight.value = state.night;
  u.skyWet.value = state.wet;
  u.skyFog.value = state.fogDensity;
  u.skyCloud.value = state.cloud;
  u.skySun.value.set(state.sun.dir);
  u.skyWind.value.set(state.wind);
  u.skySnow.value = state.snowCover;
}

export function advanceSkyDrift(wind, dt) {
  const drift = skyUniforms.skyDrift.value;
  drift[0] = (drift[0] + wind[0] * dt) % 4096;
  drift[1] = (drift[1] + wind[1] * dt) % 4096;
}

const glslNumber = v => Number.isInteger(v) ? v.toFixed(1) : String(v);

export function installHeightFog(T) {
  const low = glslNumber(FOG.top - FOG.soft / 2), high = glslNumber(FOG.top + FOG.soft / 2), clearAir = glslNumber(FOG.clearAir);
  const chunk = T.ShaderChunk;
  chunk.fog_pars_vertex = "#ifdef USE_FOG\n\tvarying float vFogDepth;\n\tvarying vec3 vFogWorld;\n#endif";
  chunk.fog_vertex = "#ifdef USE_FOG\n\tvFogDepth = - mvPosition.z;\n\tvFogWorld = transpose( mat3( viewMatrix ) ) * ( mvPosition.xyz - viewMatrix[ 3 ].xyz );\n#endif";
  chunk.fog_pars_fragment = `#ifdef USE_FOG
\tuniform vec3 fogColor;
\tvarying float vFogDepth;
\tvarying vec3 vFogWorld;
\t#ifdef FOG_EXP2
\t\tuniform float fogDensity;
\t\tfloat fogLayer( float y ) { float m = clamp( y, ${low}, ${high} ) - ${low}; return min( y, ${low} ) + m - m * m / ( 2.0 * ( ${high} - ${low} ) ); }
\t\tfloat fogDepthAlong( vec3 from, vec3 to ) {
\t\t\tfloat dy = to.y - from.y;
\t\t\tfloat mean = abs( dy ) > 0.01 ? ( fogLayer( to.y ) - fogLayer( from.y ) ) / dy : clamp( ( ${high} - 0.5 * ( to.y + from.y ) ) / ( ${high} - ${low} ), 0.0, 1.0 );
\t\t\treturn length( to - from ) * ( fogDensity * mean + ${clearAir} );
\t\t}
\t#else
\t\tuniform float fogNear;
\t\tuniform float fogFar;
\t#endif
#endif`;
  chunk.fog_fragment = `#ifdef USE_FOG
\t#ifdef FOG_EXP2
\t\tfloat fogFactor = 1.0 - exp( - fogDepthAlong( cameraPosition, vFogWorld ) );
\t#else
\t\tfloat fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
\t#endif
\tgl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
#endif`;
}

const SKY_VERTEX = `
varying vec3 vSkyDir;
void main(){
  vSkyDir = position;
  vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
  gl_Position = p.xyww;
}`;

const SKY_FRAGMENT = `
varying vec3 vSkyDir;
uniform vec3 skyZenith;
uniform vec3 skyHorizon;
uniform vec3 skyGround;
uniform vec3 skyFogColour;
uniform vec3 skySunColour;
uniform vec3 skyCloudLight;
uniform vec3 skyCloudShade;
uniform vec3 skyStars;
uniform vec3 skySunDir;
uniform vec4 skyMood;
uniform vec3 skyDrift;
float skyHash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float skyNoise(vec2 p){vec2 i=floor(p),f=fract(p),u=f*f*(3.0-2.0*f);
  return mix(mix(skyHash(i),skyHash(i+vec2(1.0,0.0)),u.x),mix(skyHash(i+vec2(0.0,1.0)),skyHash(i+vec2(1.0,1.0)),u.x),u.y);}
float skyBillow(vec2 p){float s=0.0,a=0.5;for(int k=0;k<5;k++){s+=a*skyNoise(p);p=p*2.03+vec2(17.1,9.3);a*=0.5;}return s;}
void main(){
  vec3 d = normalize(vSkyDir);
  float h = d.y;
  float cloud = skyMood.x, night = skyMood.y, flash = skyMood.z, fogBand = skyMood.w;
  vec3 colour = mix(skyHorizon, skyZenith, pow(max(h, 0.0), 0.55));
  float facing = max(dot(d, skySunDir), 0.0);
  colour += skySunColour * (0.32 * pow(facing, 7.0) + 0.55 * pow(facing, 90.0)) * (1.0 - 0.85 * cloud);
  float disc = smoothstep(0.99952, 0.99972, facing) * step(-0.03, skySunDir.y) * (1.0 - smoothstep(0.55, 0.95, cloud));
  colour = mix(colour, skySunColour * 3.0, disc);
  if (h > 0.0) {
    vec3 cell = floor(d * 260.0);
    float star = step(0.9978, fract(sin(dot(cell, vec3(12.9898, 78.233, 37.719))) * 43758.5453));
    colour += skyStars * star * night * (1.0 - cloud) * smoothstep(0.02, 0.3, h);
    vec2 uv = d.xz / (h + 0.11) * 1.4 + skyDrift.xy;
    float billow = skyBillow(uv);
    float cover = smoothstep(1.02 - cloud, 1.32 - cloud * 0.6, billow + 0.28 * cloud);
    float lit = clamp(0.5 + 0.9 * (skyBillow(uv + skySunDir.xz * 0.08) - billow) + 0.35 * facing, 0.0, 1.0);
    vec3 deck = mix(skyCloudShade, skyCloudLight, lit);
    colour = mix(colour, deck, cover * smoothstep(0.0, 0.08, h));
  }
  colour = mix(colour, skyFogColour, fogBand * (1.0 - smoothstep(0.0, 0.3, abs(h))));
  colour = mix(colour, skyGround, smoothstep(0.0, -0.06, h));
  colour += flash * vec3(0.55, 0.6, 0.7) * (0.4 + 0.6 * max(h, 0.0));
  gl_FragColor = vec4(colour, 1.0);
  #include <colorspace_fragment>
}`;

export function createSkyDome(T) {
  const vec = () => ({value: new T.Color()});
  const uniforms = {skyZenith: vec(), skyHorizon: vec(), skyGround: vec(), skyFogColour: vec(), skySunColour: vec(), skyCloudLight: vec(), skyCloudShade: vec(), skyStars: vec(),
    skySunDir: {value: new T.Vector3(0, 1, 0)}, skyMood: {value: new T.Vector4()}, skyDrift: {value: new T.Vector3()}};
  const material = new T.ShaderMaterial({uniforms, vertexShader: SKY_VERTEX, fragmentShader: SKY_FRAGMENT, side: T.BackSide, depthWrite: false});
  const mesh = new T.Mesh(new T.SphereGeometry(1, 48, 24), material);
  mesh.name = "Sky";
  mesh.frustumCulled = false;
  mesh.renderOrder = 1e9;
  mesh.userData.skyLayer = true;
  const drift = [0, 0];
  function update(look, time, dt) {
    const state = look.sky, colours = look.skyColours, C = SKY_COLOURS;
    if (!state) return;
    drift[0] += state.wind[0] * dt * 0.006;
    drift[1] += state.wind[1] * dt * 0.006;
    const s = Math.sin(state.sun.elevation), sunUp = smooth(-0.04, 0.12, s);
    uniforms.skyZenith.value.setRGB(...colours.zenith);
    uniforms.skyHorizon.value.setRGB(...colours.horizon);
    uniforms.skyGround.value.setRGB(...colours.ground);
    uniforms.skyFogColour.value.setRGB(...colours.fog);
    uniforms.skySunColour.value.setRGB(...look.sun.color.map((v, i) => v * mix(C.dusk[i], 1, smooth(0, 0.3, s)) * sunUp));
    const level = 0.035 + 0.95 * state.daylight;
    uniforms.skyCloudLight.value.setRGB(...colours.horizon.map((v, i) => mix(v * 1.15, C.horizonOvercast[i] * level, state.cloud) + look.sun.color[i] * sunUp * 0.18 * (1 - state.cloud)));
    uniforms.skyCloudShade.value.setRGB(...colours.horizon.map((v, i) => mix(v * 0.72, C.zenithOvercast[i] * level * 0.82, state.cloud)));
    uniforms.skyStars.value.setRGB(...C.stars);
    uniforms.skySunDir.value.fromArray(state.sun.dir);
    uniforms.skyMood.value.set(state.cloud, state.night, state.flash, clamp01(state.fogDensity * 3));
    uniforms.skyDrift.value.set(drift[0], drift[1], time);
  }
  return {mesh, update, dispose: () => { mesh.geometry.dispose(); material.dispose(); }};
}
