export const TICK_SECONDS = 0.125;
export const SKY_RATE = 120;
const SKY_HOURS = "device";
export const FOG = Object.freeze({top: 3, soft: 2, clearAir: 0.0005, peak: 0.32});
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

export const SITE_WATER = Object.freeze([0.028, 0.159, 0.238]);

export const SKY_COLOURS = Object.freeze({
  windowWarm: [1, 0.62, 0.3], windowOffice: [1, 0.83, 0.6], windowCool: [0.8, 0.87, 1],
  lampSodium: [1, 0.52, 0.17], lampWhite: [1, 0.9, 0.74], headlight: [1, 0.93, 0.78], taillight: [0.9, 0.1, 0.03],
  rain: [0.52, 0.57, 0.64], snow: [0.86, 0.89, 0.93], lightning: [0.86, 0.9, 1], stars: [0.86, 0.89, 1], sunDisc: [1, 0.9, 0.72],
  surroundLand: [0.4, 0.385, 0.34], foam: [0.3, 0.42, 0.44],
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

function shuffled(seed, lat, index, season) {
  const names = conditionsFor(lat, season);
  const random = randomFrom(hashOf(seed, index, "weather-deck"));
  for (let i = names.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [names[i], names[j]] = [names[j], names[i]];
  }
  return {names, random};
}

function deck(seed, lat, index, season) {
  const {names, random} = shuffled(seed, lat, index, season);
  if (names[0] === shuffled(seed, lat, index - 1, season).names.at(-1)) [names[0], names[1]] = [names[1], names[0]];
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

export function weatherAt(seed, lat, ms, season) {
  const segment = deck(seed, lat, Math.floor(ms / HALF_DAY), season).find(s => ms < s.end) ?? null;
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

function ground(seed, lat, ms, season) {
  const step = 15 * MINUTE;
  let wet = 0, cover = 0;
  for (let i = 0; i < 40; i++) {
    const w = weatherAt(seed, lat, ms - i * step, season);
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

const weatherTime = (place, tick) => place.start + tick * TICK_SECONDS * SKY_RATE * 1000;

export const AIR_SCALE = Object.freeze({wind: 4, metres: 4, gust: 1.5, rain: 8, snow: 2, clearView: 20000, fogView: 1000, gustMs: 15000, ease: 60000, every: 600000});
const WMO = new Set([0, 1, 2, 3, 45, 48, 51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 71, 73, 75, 77, 80, 81, 82, 85, 86, 95, 96, 99]);
const RANGES = Object.freeze({temperature: [-90, 60], humidity: [0, 1], windSpeed: [0, 120], windGust: [0, 120], windFrom: [0, 360], rain: [0, 300], snow: [0, 30], cloud: [0, 1]});
const CREDIT = Object.freeze({text: "CC BY 4.0", href: "https://open-meteo.com/"});

const codeKind = code => code >= 95 ? "thunder" : code >= 85 ? "snow" : code >= 80 ? "rain" : code >= 71 ? "snow" : code >= 61 ? "rain" : code >= 51 ? "drizzle" : code >= 45 ? "fog" : "dry";
const FLOOR = Object.freeze({drizzle: {rain: 0.2}, rain: {rain: 0.35}, thunder: {rain: 0.8}, snow: {snow: 0.3}, fog: {fog: 0.75}});

const DRAWN = Object.freeze({clear: fogFor({fog: 0, rain: 0, snow: 0}), thick: fogFor({fog: 1, rain: 1, snow: 1})});
const extinction = metres => AIR_SCALE.metres * 3.912 / metres;

export const airVisibility = density => AIR_SCALE.metres * 3.912 / (extinction(AIR_SCALE.clearView) + (density - DRAWN.clear) * profile(1.5));

export const densityForAir = metres => Math.min(DRAWN.thick, Math.max(DRAWN.clear,
  DRAWN.clear + (extinction(metres) - extinction(AIR_SCALE.clearView)) / profile(1.5)));

const fogFromVisibility = (visibility, rain, snow) => clamp01((densityForAir(visibility) - fogFor({fog: 0, rain, snow})) / FOG.peak);

function liveCondition(kind, sky, visibility) {
  if (kind === "snow") return ["snow", sky.snow];
  if (kind === "rain" || kind === "drizzle" || kind === "thunder" || sky.rain >= 0.1) return ["rain", sky.rain];
  if (sky.snow >= 0.1) return ["snow", sky.snow];
  if (kind === "fog" || (visibility !== null && visibility < AIR_SCALE.fogView)) return ["fog", sky.fog];
  if (sky.speed >= 9) return ["wind", clamp01((sky.speed - 5) / 7)];
  if (sky.cloud >= 0.7) return ["overcast", clamp01((sky.cloud - 0.35) / 0.65)];
  return ["clear", clamp01(1 - sky.cloud / 0.35)];
}

export function liveSky(reading) {
  const kind = codeKind(reading.code), floor = FLOOR[kind] ?? {};
  const rain = Math.max(clamp01(Math.sqrt(reading.rain / AIR_SCALE.rain)), floor.rain ?? 0);
  const snow = Math.max(clamp01(Math.sqrt(reading.snow / AIR_SCALE.snow)), floor.snow ?? 0);
  const fog = reading.visibility === null ? floor.fog ?? 0 : fogFromVisibility(reading.visibility, rain, snow);
  const toward = (reading.windFrom + 180) * RAD;
  const sky = {cloud: reading.cloud, fog, rain, snow, speed: reading.windSpeed, gust: Math.max(reading.windGust, reading.windSpeed), toward: [Math.sin(toward), -Math.cos(toward)]};
  const [condition, intensity] = liveCondition(kind, sky, reading.visibility);
  return {condition, intensity, ...sky};
}

const inRange = (value, [low, high]) => typeof value === "number" && Number.isFinite(value) && value >= low && value <= high;

function liveEntry(answer) {
  if (!answer || (answer.source !== "live" && answer.source !== "stale") || !Number.isFinite(answer.observed)) return null;
  const r = answer.reading;
  if (!r || !Object.entries(RANGES).every(([key, range]) => inRange(r[key], range))) return null;
  if (!WMO.has(r.code) || typeof r.thunder !== "boolean" || typeof r.freezing !== "boolean") return null;
  if (r.visibility !== null && !inRange(r.visibility, [0, 100000])) return null;
  const reading = {temperature: r.temperature, windSpeed: r.windSpeed, windGust: r.windGust, windFrom: r.windFrom, rain: r.rain, snow: r.snow,
    cloud: r.cloud, visibility: r.visibility, code: r.code, thunder: r.thunder, freezing: r.freezing};
  return {source: answer.source, observed: answer.observed, reading};
}

function liveGround(previous, sky, reading, elapsed) {
  const wetTarget = (sky.rain + 0.4 * sky.snow) * 2.5 / 1.2, coverTarget = sky.snow * 2.5;
  if (!previous) return {wet: clamp01(0.5 * wetTarget), snowCover: clamp01(0.5 * coverTarget)};
  const melt = reading.temperature <= 0 ? 48 * HOUR : 5 * HOUR / (1 + reading.temperature / 4);
  return {wet: clamp01(wetTarget + (previous.wet - wetTarget) * Math.exp(-elapsed / (2.5 * HOUR))),
    snowCover: clamp01(coverTarget + (previous.snowCover - coverTarget) * Math.exp(-elapsed / melt))};
}

export function nextLive(previous, answer, now) {
  const entry = liveEntry(answer);
  if (!entry) return null;
  if (previous && previous.to.observed === entry.observed) return previous.to.source === entry.source ? previous : {...previous, to: {...previous.to, source: entry.source}};
  const sky = liveSky(entry.reading), elapsed = previous ? Math.max(0, entry.observed - previous.to.observed) : 0;
  return {from: previous?.to ?? null, to: {...entry, sky, ground: liveGround(previous?.to.ground ?? null, sky, entry.reading, elapsed)}, since: now};
}

export function liveWeatherWanted(params, webdriver) {
  const asked = params.get("weather");
  if (asked === "sim") return false;
  if (asked === "live") return true;
  return !params.has("check") && !webdriver;
}

const clockText = ms => { const d = new Date(ms); return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };

export function weatherCredit(live) {
  if (!live) return {text: "Weather: simulated", link: null};
  const time = clockText(live.to.observed);
  return {text: live.to.source === "stale" ? "Weather: last reading " + time + ", Open-Meteo" : "Weather: live, Open-Meteo, " + time, link: {...CREDIT}};
}

function liveNow(place, now) {
  const {from, to, since} = place.live, a = from ?? to, t = from ? smooth(0, AIR_SCALE.ease, now - since) : 1;
  const sky = key => mix(a.sky[key], to.sky[key], t), read = key => mix(a.reading[key], to.reading[key], t);
  const speed = sky("speed"), gust = sky("gust"), way = [mix(a.sky.toward[0], to.sky.toward[0], t), mix(a.sky.toward[1], to.sky.toward[1], t)];
  const length = Math.hypot(...way) || 1, toward = [way[0] / length, way[1] / length];
  const gusting = speed + (gust - speed) * noise(hashOf(place.seed, "live-gust"), now / AIR_SCALE.gustMs);
  const shown = t < 0.5 ? a.sky : to.sky;
  const weather = {condition: shown.condition, intensity: shown.intensity, cloud: sky("cloud"), fog: sky("fog"), rain: sky("rain"), snow: sky("snow"),
    wind: [toward[0] * gusting / AIR_SCALE.wind, toward[1] * gusting / AIR_SCALE.wind]};
  const ground = {wet: mix(a.ground.wet, to.ground.wet, t), snowCover: mix(a.ground.snowCover, to.ground.snowCover, t)};
  const visibility = a.reading.visibility !== null && to.reading.visibility !== null ? read("visibility") : to.reading.visibility;
  return {weather, ground, fogDensity: visibility === null ? null : densityForAir(visibility), air: {source: to.source, observedAt: to.observed, temperature: read("temperature"), windSpeed: speed, windGust: gust, windToward: toward,
    rain: read("rain"), snow: read("snow"), visibility, thunder: to.reading.thunder, freezing: to.reading.freezing}};
}

function seededTemperature(place, state, at) {
  const size = Math.abs(place.lat), hemisphere = place.lat >= 0 ? 1 : -1;
  const day = (state.ms - Date.UTC(new Date(state.ms).getUTCFullYear(), 0, 1)) / 86400000;
  const season = -0.3 * size * Math.cos(TAU * (day - 20) / 365.25) * hemisphere;
  const diurnal = 4 * (1 - 0.6 * state.cloud) * Math.cos(TAU * (state.hour - 15) / 24);
  const wobble = 3 * (noise(hashOf(place.seed, "temperature"), at / (6 * HOUR)) - 0.5);
  const temperature = 28 - 0.42 * size + season + diurnal - 2 * state.rain + wobble;
  if (state.snow > 0.05) return Math.min(temperature, 0.5);
  if (state.rain > 0.05) return Math.max(temperature, 1.5);
  return temperature;
}

function seededAir(state, place, at) {
  const speed = Math.hypot(...state.wind) * AIR_SCALE.wind, temperature = seededTemperature(place, state, at);
  return {source: "simulated", observedAt: state.ms, temperature, windSpeed: speed, windGust: AIR_SCALE.gust * speed,
    windToward: speed > 0 ? state.wind.map(v => v * AIR_SCALE.wind / speed) : [1, 0], rain: AIR_SCALE.rain * state.rain ** 2, snow: AIR_SCALE.snow * state.snow ** 2,
    visibility: airVisibility(state.fogDensity), thunder: state.rain >= 0.6, freezing: temperature <= 0, wet: state.wet, snowCover: state.snowCover};
}

const solarHour = (lon, ms) => ((ms / HOUR + lon / 15) % 24 + 24) % 24;

const SHOWN = Object.freeze({
  device: (place, now) => now - (place.clock.zone(now) + 4 * place.lon) * MINUTE,
  place: (place, now) => now,
});

const atHour = (lon, ms, hour) => (Math.floor((ms / HOUR + lon / 15) / 24) * 24 + hour - lon / 15) * HOUR;

export function skyState(place, tick, pin = null) {
  const now = place.clock.now(), at = weatherTime(place, tick);
  const shown = SHOWN[place.hours ?? SKY_HOURS](place, now);
  const ms = pin?.hour != null ? atHour(place.lon, shown, pin.hour) : shown;
  const sun = solarPosition(place.lat, place.lon, ms);
  const s = Math.sin(sun.elevation);
  const live = pin?.condition || !place.live ? null : liveNow(place, now);
  const weather = pin?.condition ? pinned(pin) : live ? live.weather : weatherAt(place.seed, place.lat, at, now);
  const soil = pin?.condition ? {wet: pin.condition === "rain" ? pin.intensity ?? 1 : 0, snowCover: pin.condition === "snow" ? pin.intensity ?? 1 : 0} : live ? live.ground : ground(place.seed, place.lat, at, now);
  const fogDensity = live?.fogDensity ?? fogFor(weather);
  const state = {ms, hour: solarHour(place.lon, ms), sun: {...sun, dir: sunVector(sun)}, daylight: smooth(-0.1, 0.17, s), night: 1 - smooth(-0.17, 0.03, s), ...weather, ...soil,
    flash: strike(place.seed, at, weather.rain), fogDensity, visibility: visibilityFor(fogDensity), glow: place.glow ?? 1};
  return {...state, air: live ? {...live.air, visibility: live.air.visibility ?? airVisibility(state.fogDensity), wet: state.wet, snowCover: state.snowCover} : seededAir(state, place, at)};
}

function pinned({condition, intensity = 1}) {
  const air = AIR[condition] ?? AIR.clear, calm = AIR.calm;
  const blend = key => mix(calm[key], air[key], intensity);
  return {condition, intensity, cloud: blend("cloud"), fog: blend("fog"), rain: blend("rain"), snow: blend("snow"), wind: [blend("wind"), 0]};
}

const blend3 = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

export const EXPOSURE = Object.freeze({day: 1, night: 1.3});

export const NIGHT_LIGHT = Object.freeze({city: 1, open: 0.22});

export const nightLight = state => mix(NIGHT_LIGHT.open, NIGHT_LIGHT.city, clamp01(state.glow ?? 1));

export const exposureFor = state => mix(EXPOSURE.night, EXPOSURE.day, smooth(0, 1, state.daylight));

export function skyColours(state) {
  const C = SKY_COLOURS, s = Math.sin(state.sun.elevation), day = state.daylight, cloud = state.cloud;
  const twilight = smooth(-0.14, -0.01, s) * (1 - smooth(0.04, 0.28, s)) * (1 - 0.8 * cloud);
  const heavy = smooth(0.55, 1, cloud);
  const zenith = blend3(C.zenithNight, blend3(C.zenithDay, C.zenithOvercast, heavy), day);
  const horizon = blend3(blend3(C.horizonNight, blend3(C.horizonDay, C.horizonOvercast, heavy), day), C.dusk, twilight * 0.25);
  const level = 0.06 + 0.94 * day;
  const fog = blend3(horizon, C.fogDay.map(v => v * level), clamp01(state.fogDensity * 4));
  return {zenith, horizon, fog, twilight, ground: horizon.map(v => v * 0.55)};
}

export function exposedWeather(state) {
  return {condition: state.condition, intensity: state.intensity, wind: [state.wind[0], state.wind[1]], visibility: state.visibility,
    daylight: state.daylight, wet: state.wet, readingRange: readingRange(state, READ_HEIGHT), air: state.air};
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

export const ENVIRONMENT = Object.freeze({size: 64, every: 2000});

const SKY_DIFFUSE = "iblIrradiance += getIBLIrradiance( geometryNormal );";

export const specularSky = chunk => chunk.includes(SKY_DIFFUSE) ? chunk.replace(SKY_DIFFUSE, "") : chunk.includes("getIBLRadiance") && !chunk.includes("getIBLIrradiance") ? chunk : null;

export function installSpecularSky(T) {
  const chunk = specularSky(T.ShaderChunk.lights_fragment_maps);
  if (chunk === null) return false;
  T.ShaderChunk.lights_fragment_maps = chunk;
  return true;
}

export function environmentWork(stage, now, dueAt) {
  if (stage < 0 && now < dueAt) return {stage, dueAt, work: null};
  const next = stage < 0 ? 0 : stage;
  if (next < 6) return {stage: next + 1, dueAt, work: "face " + next};
  return {stage: -1, dueAt: now + ENVIRONMENT.every, work: "filter"};
}

export function createSkyEnvironment(T, renderer, dome) {
  const scene = new T.Scene(), cubeTarget = new T.WebGLCubeRenderTarget(ENVIRONMENT.size, {type: T.HalfFloatType});
  const cube = new T.CubeCamera(0.1, 10, cubeTarget), pmrem = new T.PMREMGenerator(renderer);
  scene.add(new T.Mesh(dome.mesh.geometry, dome.mesh.material), cube);
  cube.coordinateSystem = renderer.coordinateSystem;
  cube.updateCoordinateSystem();
  let stage = -1, dueAt = 0, output = null;
  function renderFace(face) {
    const target = renderer.getRenderTarget(), activeFace = renderer.getActiveCubeFace(), level = renderer.getActiveMipmapLevel();
    renderer.setRenderTarget(cubeTarget, face);
    renderer.render(scene, cube.children[face]);
    renderer.setRenderTarget(target, activeFace, level);
  }
  function filter() {
    output = pmrem.fromCubemap(cubeTarget.texture, output);
    return output.texture;
  }
  function step(now, from) {
    const next = environmentWork(stage, now, dueAt);
    if (stage < 0 && next.work) { cube.position.copy(from); cube.updateMatrixWorld(true); }
    stage = next.stage; dueAt = next.dueAt;
    if (next.work === "filter") return filter();
    if (next.work) renderFace(Number(next.work.slice(5)));
    return output?.texture ?? null;
  }
  function prime(from) {
    cube.position.copy(from);
    cube.updateMatrixWorld(true);
    for (let face = 0; face < 6; face++) renderFace(face);
    stage = -1; dueAt = performance.now() + ENVIRONMENT.every;
    return filter();
  }
  return {step, prime, dispose: () => { cubeTarget.dispose(); output?.dispose(); pmrem.dispose(); }};
}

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
  gl_Position = vec4(p.xy, p.w * 0.999999, p.w);
}`;

const SKY_FRAGMENT = () => `
varying vec3 vSkyDir;
uniform vec3 skyZenith;
uniform vec3 skyHorizon;
uniform vec3 skyHaze;
uniform vec3 skySunColour;
uniform vec3 skyDusk;
uniform vec3 skyCloudLight;
uniform vec3 skyCloudShade;
uniform vec3 skyStars;
uniform vec3 skyMoon;
uniform vec3 skySunDir;
uniform vec3 skyMoonDir;
uniform vec4 skyMood;
uniform vec3 skyDrift;
uniform vec3 skyGroundLight;
uniform vec3 skySides[4];
uniform float skyWater[4];
uniform float skyClock;
uniform vec4 skySite;
float skyHash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float skyNoise(vec2 p){vec2 i=floor(p),f=fract(p),u=f*f*(3.0-2.0*f);
  return mix(mix(skyHash(i),skyHash(i+vec2(1.0,0.0)),u.x),mix(skyHash(i+vec2(0.0,1.0)),skyHash(i+vec2(1.0,1.0)),u.x),u.y);}
float skyBillow(vec2 p){float s=0.0,a=0.5;for(int k=0;k<5;k++){s+=a*skyNoise(p);p=p*2.03+vec2(17.1,9.3);a*=0.5;}return s;}
float skyLayer(float y){float m=clamp(y,${FOG.top - FOG.soft / 2}.0,${FOG.top + FOG.soft / 2}.0)-${FOG.top - FOG.soft / 2}.0;return min(y,${FOG.top - FOG.soft / 2}.0)+m-m*m/(2.0*${FOG.soft}.0);}
vec3 skyWaves(vec2 p, vec3 albedo){
  float blur = length(fwidth(p));
  float fine = 1.0 - smoothstep(0.08, 0.3, blur);
  float broad = 1.0 - smoothstep(2.0, 6.0, blur);
  float wave = sin(p.y * 6.0 + skyClock * 2.3 + 1.8 * sin(p.x * 0.71 + skyClock * 0.85));
  float ripple = sin(p.x * 3.3 + p.y * 10.0 - skyClock * 3.0 + wave * 1.55);
  float swell = sin(dot(p, vec2(0.21, 0.37)) - skyClock * 0.6);
  float foam = mix(0.0204, 0.55 * smoothstep(1.55, 2.0, wave + ripple), fine);
  return 0.95 * (albedo * (0.97 + 0.05 * wave * fine + 0.04 * swell * broad) + vec3(${SKY_COLOURS.foam.join(", ")}) * foam);
}
vec4 skyGroundAt(vec3 d){
  float lift = max(cameraPosition.y, 0.5);
  float t = lift / max(-d.y, 1e-5);
  vec3 hit = cameraPosition + d * t;
  vec2 away = hit.xz - skySite.xy;
  vec2 over = abs(away) - skySite.zw;
  float coast = (0.65 * skyNoise(hit.xz * 0.002) + 0.35 * skyNoise(hit.xz * 0.006) - 0.5) * 1.4 * max(max(over.x, over.y), 0.0);
  float across = smoothstep(-24.0, 24.0, over.x - over.y + coast);
  int ns = away.y < 0.0 ? 0 : 2, ew = away.x > 0.0 ? 1 : 3;
  vec3 land = mix(skySides[ns], skySides[ew], across);
  float wet = mix(skyWater[ns], skyWater[ew], across);
  vec3 albedo = mix(land, skyWaves(hit.xz, land), wet);
  float tau = t * (skyMood.w * (skyLayer(0.0) - skyLayer(lift)) / (0.0 - lift) + ${FOG.clearAir});
  return vec4(albedo * skyGroundLight, 1.0 - exp(-tau));
}
void main(){
  vec3 d = normalize(vSkyDir);
  float h = d.y;
  float cloud = skyMood.x, night = skyMood.y, flash = skyMood.z;
  if (h < 0.0) {
    vec4 ground = skyGroundAt(d);
    gl_FragColor = vec4(ground.rgb, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    gl_FragColor.rgb = mix(gl_FragColor.rgb, linearToOutputTexel(vec4(skyHaze, 1.0)).rgb, ground.a);
    return;
  }
  vec3 colour = mix(skyHorizon, skyZenith, pow(h, 0.5));
  float facing = max(dot(d, skySunDir), 0.0);
  float sunSide = 0.5 + 0.5 * dot(normalize(d.xz + vec2(1e-5)), normalize(skySunDir.xz + vec2(1e-5)));
  colour += skyDusk * pow(sunSide, 3.0) * (1.0 - smoothstep(0.0, 0.45, h));
  colour += skySunColour * (0.22 * pow(facing, 6.0) + 0.5 * pow(facing, 80.0)) * (1.0 - 0.85 * cloud);
  float disc = smoothstep(0.99955, 0.99972, facing) * (1.0 - smoothstep(0.55, 0.95, cloud));
  colour = mix(colour, skySunColour * 3.0, disc);
  float moonFacing = max(dot(d, skyMoonDir), 0.0);
  float clearNight = night * (1.0 - 0.85 * cloud);
  colour += skyMoon * clearNight * (0.06 * pow(moonFacing, 24.0) + smoothstep(0.99975, 0.99985, moonFacing));
  vec3 cell = floor(d * 900.0);
  float star = step(0.99935, fract(sin(dot(cell, vec3(12.9898, 78.233, 37.719))) * 43758.5453));
  colour += skyStars * star * clearNight * smoothstep(0.02, 0.3, h);
  float need = 1.0 - 1.25 * cloud;
  vec2 uv = d.xz / (h + 0.11) * 1.4 + skyDrift.xy;
  if (need < 0.97 && 0.5 * skyNoise(uv) + 0.47 > need) {
    float billow = skyBillow(uv);
    float cover = smoothstep(1.0 - cloud * 0.95, 1.25 - cloud * 0.6, billow + 0.3 * cloud) * smoothstep(0.0, 0.1, h);
    if (cover > 0.001) {
      float lit = clamp(0.55 + 1.1 * (skyBillow(uv + skySunDir.xz * 0.09) - billow) + 0.3 * facing, 0.0, 1.0);
      vec3 deck = mix(skyCloudShade, skyCloudLight, lit) + skyDusk * 0.6 * pow(sunSide, 2.0) * (1.0 - cloud);
      colour = mix(colour, deck, cover);
    }
  }
  colour = mix(colour, skyHaze, exp(-h * mix(14.0, 3.0, clamp(skyMood.w * 3.0, 0.0, 1.0))));
  colour += flash * vec3(0.55, 0.6, 0.7) * (0.4 + 0.6 * h);
  gl_FragColor = vec4(colour, 1.0);
  #include <colorspace_fragment>
}`;

export function edgeColours(geometry) {
  const position = geometry.getAttribute("position"), colour = geometry.getAttribute("color");
  geometry.computeBoundingBox();
  const {min, max} = geometry.boundingBox, band = 0.03 * Math.max(max.x - min.x, max.z - min.z);
  const sides = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i), z = position.getZ(i);
    const near = [z < min.z + band, x > max.x - band, z > max.z - band, x < min.x + band];
    near.forEach((hit, k) => {
      if (!hit) return;
      sides[k][0] += colour ? colour.getX(i) : 0.3;
      sides[k][1] += colour ? colour.getY(i) : 0.3;
      sides[k][2] += colour ? colour.getZ(i) : 0.3;
      sides[k][3] += 1;
    });
  }
  return {sides: sides.map(([r, g, b, n]) => n ? [r / n, g / n, b / n] : [0.3, 0.3, 0.3]), centre: [(min.x + max.x) / 2, (min.z + max.z) / 2], half: [(max.x - min.x) / 2, (max.z - min.z) / 2]};
}

export function createSkyDome(T) {
  const vec = () => ({value: new T.Color()});
  const uniforms = {skyZenith: vec(), skyHorizon: vec(), skyHaze: vec(), skySunColour: vec(), skyDusk: vec(), skyCloudLight: vec(), skyCloudShade: vec(), skyStars: vec(), skyMoon: vec(),
    skyGroundLight: vec(), skySides: {value: [0, 1, 2, 3].map(() => new T.Color(0.3, 0.3, 0.3))}, skyWater: {value: [0, 0, 0, 0]}, skyClock: {value: 0}, skySite: {value: new T.Vector4(0, 0, 100, 100)},
    skySunDir: {value: new T.Vector3(0, 1, 0)}, skyMoonDir: {value: new T.Vector3(0, 1, 0)}, skyMood: {value: new T.Vector4()}, skyDrift: {value: new T.Vector3()}};
  const material = new T.ShaderMaterial({uniforms, vertexShader: SKY_VERTEX, fragmentShader: SKY_FRAGMENT(), side: T.BackSide, depthWrite: false});
  const mesh = new T.Mesh(new T.SphereGeometry(1, 48, 24), material);
  mesh.name = "Sky";
  mesh.frustumCulled = false;
  mesh.renderOrder = 1e9;
  mesh.userData.skyLayer = true;
  const drift = [0, 0];
  let urban = 0;
  function setGround({sides, water, centre, half}, city) {
    sides.forEach((rgb, k) => uniforms.skySides.value[k].setRGB(...rgb));
    uniforms.skyWater.value = water.map(Number);
    uniforms.skySite.value.set(centre[0], centre[1], half[0], half[1]);
    urban = city ? 1 : 0;
  }
  function update(look, time, dt, irradiance) {
    const state = look.sky, colours = look.skyColours, C = SKY_COLOURS;
    if (!state) return;
    drift[0] += state.wind[0] * dt * 0.006;
    drift[1] += state.wind[1] * dt * 0.006;
    const s = Math.sin(state.sun.elevation), sunUp = smooth(-0.04, 0.12, s), cloud = state.cloud;
    const level = 0.035 + 0.95 * state.daylight, heavy = smooth(0.6, 1, cloud);
    const sunTint = look.sun.color.map((v, i) => v * mix(C.dusk[i], 1, smooth(0, 0.3, s)) * sunUp);
    uniforms.skyZenith.value.setRGB(...colours.zenith);
    uniforms.skyHorizon.value.setRGB(...colours.horizon);
    uniforms.skyHaze.value.setRGB(...colours.fog);
    uniforms.skySunColour.value.setRGB(...sunTint);
    uniforms.skyDusk.value.setRGB(...C.dusk.map(v => v * colours.twilight * 0.6));
    uniforms.skyCloudLight.value.setRGB(...[0.93, 0.94, 0.96].map((v, i) => mix(v * level + sunTint[i] * 0.25 * (1 - heavy), C.horizonOvercast[i] * level, heavy * 0.6)));
    uniforms.skyCloudShade.value.setRGB(...[0.52, 0.56, 0.62].map((v, i) => mix(v, v * 0.8, cloud) * level + urban * state.night * cloud * [0.05, 0.03, 0.016][i]));
    uniforms.skyStars.value.setRGB(...C.stars);
    uniforms.skyMoon.value.setRGB(...C.stars.map(v => v * 0.9));
    uniforms.skyGroundLight.value.setRGB(...irradiance.map(v => v / Math.PI));
    uniforms.skySunDir.value.fromArray(state.sun.dir);
    uniforms.skyMoonDir.value.fromArray(sunVector({elevation: 0.75, azimuth: state.sun.azimuth + Math.PI}));
    uniforms.skyMood.value.set(cloud, state.night, state.flash, state.fogDensity);
    uniforms.skyDrift.value.set(drift[0], drift[1], time);
    uniforms.skyClock.value = performance.now() / 1000 % 3600;
  }
  return {mesh, update, setGround, dispose: () => { mesh.geometry.dispose(); material.dispose(); }};
}

const FALL_VERTEX = `
attribute vec4 drop;
uniform vec3 fallOrigin;
uniform vec3 fallBox;
uniform vec4 fallShape;
uniform vec2 fallWind;
uniform vec2 fallMix;
uniform float fallPixel;
varying vec2 vCorner;
varying float vSnow;
varying float vFade;
void main(){
  float snow = step(drop.w, fallMix.x);
  float speed = fallShape.y * mix(1.0, 0.14, snow) * (0.85 + 0.3 * fract(drop.w * 7.13));
  vec3 travel = vec3(fallWind.x, -speed, fallWind.y) * fallShape.x;
  travel.xz += snow * vec2(sin(fallShape.x * 1.3 + drop.x * 40.0), cos(fallShape.x * 1.1 + drop.z * 40.0)) * fallShape.z * 6.0;
  vec3 local = fract(drop.xyz + (travel - fallOrigin) / fallBox);
  vec3 point = fallOrigin + fallBox * local;
  vec3 way = normalize(vec3(fallWind.x, -speed, fallWind.y));
  vec3 toCamera = normalize(cameraPosition - point);
  vec3 side = normalize(cross(way, toCamera));
  vec3 up = normalize(mix(way, cross(toCamera, side), snow));
  float away = length(cameraPosition - point);
  float nearness = 1.0 - smoothstep(fallMix.y * 2.0, fallShape.y, away);
  float flakePixels = mix(2.0, 6.0, nearness * nearness) * (0.6 + 0.8 * fract(drop.w * 13.7));
  float width = mix(fallShape.z, fallPixel * away * flakePixels, snow);
  float streakLength = mix(fallShape.w, width, snow);
  vec3 world = point + side * position.x * width + up * (position.y - 0.5) * streakLength;
  vec3 edge = min(local, 1.0 - local);
  float thin = mix(1.0, step(fract(drop.w * 31.1), mix(1.0, 0.3, nearness)), snow);
  vFade = smoothstep(0.0, 0.08, min(edge.x, min(edge.y, edge.z))) * smoothstep(fallMix.y, fallMix.y * 3.0, away) * thin;
  vCorner = position.xy;
  vSnow = snow;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}`;

const FALL_FRAGMENT = `
uniform vec3 fallRain;
uniform vec3 fallSnow;
uniform float fallAlpha;
varying vec2 vCorner;
varying float vSnow;
varying float vFade;
void main(){
  float streak = (1.0 - abs(vCorner.x) * 2.0) * smoothstep(0.0, 0.35, vCorner.y) * (1.0 - smoothstep(0.65, 1.0, vCorner.y));
  float flake = 1.0 - smoothstep(0.22, 0.5, length(vec2(vCorner.x, vCorner.y - 0.5)));
  float alpha = fallAlpha * vFade * mix(streak * 0.7, flake, vSnow);
  if (alpha < 0.004) discard;
  gl_FragColor = vec4(mix(fallRain, fallSnow, vSnow), alpha);
  #include <colorspace_fragment>
}`;

export const FALL_ALPHA = Object.freeze({view: 0.55, camera: 0.22});
export const FALL_DENSITY = Object.freeze({view: 1 / 110, camera: 1 / 400});

export function createPrecipitation(T, count = 10000) {
  const geometry = new T.InstancedBufferGeometry();
  geometry.setAttribute("position", new T.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0], 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const random = randomFrom(0x5eed);
  geometry.setAttribute("drop", new T.InstancedBufferAttribute(Float32Array.from({length: count * 4}, random), 4));
  geometry.instanceCount = 0;
  const uniforms = {fallOrigin: {value: new T.Vector3()}, fallBox: {value: new T.Vector3(1, 1, 1)}, fallShape: {value: new T.Vector4()}, fallWind: {value: new T.Vector2()},
    fallMix: {value: new T.Vector2()}, fallPixel: {value: 0.001}, fallRain: {value: new T.Color()}, fallSnow: {value: new T.Color()}, fallAlpha: {value: FALL_ALPHA.view}};
  const material = new T.ShaderMaterial({uniforms, vertexShader: FALL_VERTEX, fragmentShader: FALL_FRAGMENT, transparent: true, depthWrite: false});
  const mesh = new T.Mesh(geometry, material);
  mesh.name = "Precipitation";
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  mesh.userData.skyLayer = true;
  let clock = 0, amount = 0;
  const forward = new T.Vector3();
  function weather(state, dt) {
    clock += dt;
    amount = Math.min(1, state.rain + state.snow);
    const level = 0.12 + 0.88 * state.daylight;
    uniforms.fallMix.value.x = amount > 0 ? state.snow / (state.rain + state.snow) : 0;
    uniforms.fallWind.value.fromArray(state.wind);
    uniforms.fallRain.value.setRGB(...SKY_COLOURS.rain.map(v => v * level));
    uniforms.fallSnow.value.setRGB(...SKY_COLOURS.snow.map(v => v * (0.25 + 0.75 * level)));
    return amount > 0.01;
  }
  function aim(camera, rows, alpha, area) {
    uniforms.fallAlpha.value = alpha;
    geometry.instanceCount = Math.round(Math.min(count, area * (alpha < FALL_ALPHA.view ? FALL_DENSITY.camera : FALL_DENSITY.view)) * amount);
    camera.getWorldDirection(forward);
    const reach = Math.min(400, Math.max(1.5, camera.position.y / Math.max(0.15, -forward.y)));
    uniforms.fallPixel.value = 2 * Math.tan(camera.fov * Math.PI / 360) / rows;
    const pixel = reach * uniforms.fallPixel.value;
    uniforms.fallBox.value.set(reach * 1.3, reach * 1.1, reach * 1.3);
    uniforms.fallOrigin.value.copy(camera.position).addScaledVector(forward, reach * 0.55).sub(uniforms.fallBox.value.clone().multiplyScalar(0.5));
    uniforms.fallShape.value.set(clock, reach * 0.55, pixel * 1.6, pixel * 14);
    uniforms.fallMix.value.y = reach * (alpha < FALL_ALPHA.view ? 0.12 : 0.06);
  }
  return {mesh, weather, aim, dispose: () => { geometry.dispose(); material.dispose(); }};
}
