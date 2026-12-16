import {skyState, skyColours, sunVector, exposedWeather, nightLight} from "./sky.js";

export const VERSION = "living-world-3";
export const FAMILIES = Object.freeze(["painted_metal", "bare_metal", "galvanised", "rubber", "plastic", "wood", "cardboard", "concrete", "masonry", "fabric", "glass", "emissive", "hazard", "label"]);
export const PART_FAMILY = Object.freeze({paint: "painted_metal", metal: "bare_metal", galvanised: "galvanised", wood: "wood", plastic: "plastic", rubber: "rubber", fabric: "fabric", foliage: "fabric", cardboard: "cardboard", concrete: "concrete", masonry: "masonry", hazard: "hazard", label: "label", paper: "label", glass: "glass", clear: "glass", glow: "emissive"});
export const MODES = Object.freeze(["plain", "drift", "episodic", "demo"]);
export const RANGE_NAMES = Object.freeze(["plausible", "wide"]);
export const MODE_RANGE = Object.freeze({plain: "plausible", drift: "plausible", episodic: "plausible", demo: "wide"});
export const QUALITY = Object.freeze({low: {level: 0, shadow: 1024, window: 22, ratio: 1}, medium: {level: 1, shadow: 1536, window: 30, ratio: 1.5}, high: {level: 2, shadow: 2048, window: 40, ratio: 2}});
export const TICK_HZ = 8;
export const ROLES = Object.freeze({object: 0, floor: 1, wall: 2, sign: 3, fixture: 4, lane: 5, structure: 6});
export const BAKE = Object.freeze({size: 192, levels: 8, layers: 128, noise: 256, siteTexels: 1536});

const TAU = Math.PI * 2;
const srgbToLinear = c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
export const DETECTOR = Object.freeze({red: 200, green: 94, blue: 135, minPixels: 5, fill: 0.35});
export const CONE = Object.freeze({red: srgbToLinear(93.5 / 255) / srgbToLinear(200.5 / 255), blue: srgbToLinear(93.5 / 255) / srgbToLinear(135.5 / 255)});
export const MARGIN = 2;
export const GUARD = 1.5;

function mix32(x) {
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
  return (x ^ (x >>> 16)) >>> 0;
}

export function hash(...parts) {
  let h = 0x6a09e667;
  for (const part of parts) {
    if (typeof part === "string") {
      for (let i = 0; i < part.length; i++) h = mix32(h ^ (part.charCodeAt(i) + 0x100));
      h = mix32(h ^ 0x5bd1e995);
    } else {
      const v = Number.isFinite(part) ? Math.floor(part) : 0;
      h = mix32(h ^ (v >>> 0));
      h = mix32(h ^ (Math.floor(v / 4294967296) >>> 0) ^ 0x9e3779b9);
    }
  }
  return h;
}

const unit = h => h / 4294967296;

export function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const span = (r, a, b) => a + (b - a) * r();
const pickOf = (r, list) => list[Math.floor(r() * list.length) % list.length];
const clamp01 = v => Math.min(1, Math.max(0, v));
const mixNum = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, v) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const mixRgb = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const fract = v => v - Math.floor(v);

function weighted(r, table) {
  const total = table.reduce((s, [, w]) => s + w, 0);
  let x = r() * total;
  for (const [name, w] of table) { x -= w; if (x <= 0) return name; }
  return table[table.length - 1][0];
}

export function linearToOklab([r, g, b]) {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

export function oklabToLinear([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}

const inGamut = c => c.every(v => v >= -1e-7 && v <= 1 + 1e-7);

export function oklch(L, C, h) {
  const a = Math.cos(h * Math.PI / 180), b = Math.sin(h * Math.PI / 180);
  let lo = 0, hi = Math.max(0, C), rgb = oklabToLinear([L, hi * a, hi * b]);
  if (!inGamut(rgb)) {
    for (let i = 0; i < 20; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(oklabToLinear([L, mid * a, mid * b]))) lo = mid; else hi = mid;
    }
    rgb = oklabToLinear([L, lo * a, lo * b]);
  }
  return rgb.map(clamp01);
}

export function toOklch(rgb) {
  const [L, a, b] = linearToOklab(rgb);
  return [L, Math.hypot(a, b), (Math.atan2(b, a) * 180 / Math.PI + 360) % 360];
}

export function kelvin(K) {
  const t = Math.min(400, Math.max(10, K / 100));
  const r = t <= 66 ? 255 : 329.698727446 * (t - 60) ** -0.1332047592;
  const g = t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * (t - 60) ** -0.0755148492;
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  const c = [r, g, b].map(v => srgbToLinear(Math.min(255, Math.max(0, v)) / 255));
  const top = Math.max(...c);
  return c.map(v => v / top);
}

export const TINT_KELVIN = Object.freeze([2000, 2700, 4000, 6500, 9000, 14000]);
export const TINTS = Object.freeze([[1, 1, 1], ...TINT_KELVIN.map(kelvin)]);

export function markerRisk(rgb) {
  let worst = 0;
  for (const t of TINTS) {
    const r = rgb[0] * t[0], g = rgb[1] * t[1], b = rgb[2] * t[2];
    const need = Math.min(CONE.red * r, CONE.blue * b);
    if (need <= 0) continue;
    worst = Math.max(worst, g > 0 ? need / g : Infinity);
  }
  return worst;
}

export const isSafe = (rgb, margin = MARGIN) => markerRisk(rgb) * margin <= 1;
export const MARKER_HUE = toOklch([1, srgbToLinear(0x29 / 255), srgbToLinear(0xdb / 255)])[2];

export function tone(L, C, h, margin = MARGIN) {
  L = Math.min(0.97, Math.max(0.05, L));
  C = Math.max(0, C);
  h = ((h % 360) + 360) % 360;
  const away = ((h - MARKER_HUE + 540) % 360) - 180 >= 0 ? 1 : -1;
  for (let k = 0; k <= 36; k++) {
    const rgb = oklch(L, C, (h + away * 5 * k + 360) % 360);
    if (isSafe(rgb, margin)) return rgb;
  }
  for (let c = C; c > 0; c -= 0.01) {
    const rgb = oklch(L, c, h);
    if (isSafe(rgb, margin)) return rgb;
  }
  return oklch(L, 0, 0);
}

const pickTone = (r, list, jitter = [0.03, 0.008, 4]) => {
  const [L, C, H] = pickOf(r, list);
  return tone(L + span(r, -jitter[0], jitter[0]), Math.max(0, C + span(r, -jitter[1], jitter[1])), H + span(r, -jitter[2], jitter[2]));
};
const anyTone = (r, L, C, H = [0, 360]) => tone(span(r, L[0], L[1]), span(r, C[0], C[1]), span(r, H[0], H[1]));
const within = (range, r, plausible, wide) => { const [a, b] = range === "wide" ? wide : plausible; return span(r, a, b); };
const scaled = (rgb, k) => rgb.map(v => clamp01(v * k));
const RUST = r => tone(span(r, 0.36, 0.48), span(r, 0.07, 0.11), span(r, 44, 60));

const INDUSTRIAL = [[0.78, 0.008, 250], [0.62, 0.01, 250], [0.38, 0.01, 250], [0.45, 0.1, 255], [0.6, 0.08, 240], [0.5, 0.09, 155], [0.82, 0.15, 95], [0.66, 0.16, 50], [0.5, 0.16, 28], [0.92, 0.005, 95], [0.76, 0.035, 80]];
const PAINTS = {
  beam: [[0.66, 0.16, 50], [0.66, 0.16, 50], [0.66, 0.16, 50], [0.8, 0.15, 90], [0.45, 0.1, 255], [0.52, 0.1, 150]],
  rack: [[0.45, 0.1, 255], [0.45, 0.1, 255], [0.62, 0.01, 250], [0.4, 0.08, 240], [0.66, 0.16, 50], [0.75, 0.01, 250]],
  wall: [[0.82, 0.01, 250], [0.76, 0.02, 240], [0.6, 0.03, 240], [0.72, 0.03, 160], [0.88, 0.01, 95], [0.5, 0.05, 250]],
  deck: [[0.62, 0.01, 250], [0.55, 0.008, 250], [0.45, 0.1, 255]],
};
const PLASTICS = [[0.55, 0.01, 250], [0.25, 0.005, 250], [0.48, 0.12, 255], [0.5, 0.15, 28], [0.55, 0.11, 150], [0.82, 0.15, 95], [0.9, 0.01, 95], [0.68, 0.14, 55]];
const EPOXY = [[0.62, 0.012, 250], [0.7, 0.008, 90], [0.52, 0.035, 160], [0.55, 0.03, 235], [0.66, 0.03, 80], [0.48, 0.01, 250]];
const BLOCK_PAINT = [[0.86, 0.02, 90], [0.82, 0.01, 250], [0.8, 0.03, 150], [0.8, 0.03, 230], [0.75, 0.01, 90]];
const PAPERS = [[0.95, 0.008, 95], [0.9, 0.03, 95], [0.88, 0.11, 100], [0.86, 0.04, 230]];
const INKS = [[0.2, 0.005, 250], [0.3, 0.09, 260], [0.35, 0.11, 28]];

const respond = (r0, rL, rB, rC, m0, mB, mC, bump) => ({r: [r0, rL, rB, rC], m: [m0, mB, mC, bump]});

const FAMILY_MINT = {
  painted_metal(r, range, context) {
    const wide = range === "wide";
    const paints = PAINTS[context.role] ?? INDUSTRIAL;
    const main = wide ? anyTone(r, [0.3, 0.9], [0.03, 0.2]) : pickTone(r, paints);
    const mixed = r() < (wide ? 0.6 : PAINTS[context.role] ? 0.05 : 0.25);
    const slot = () => mixed ? (wide ? anyTone(r, [0.3, 0.9], [0.03, 0.2]) : pickTone(r, paints)) : scaled(main, span(r, 0.94, 1.06));
    const reveal = wide ? anyTone(r, [0.3, 0.8], [0, 0.14]) : pickTone(r, [[0.45, 0.1, 38], [0.62, 0.01, 250], [0.6, 0.008, 240]]);
    const t = {panels: r() < 0.4 ? 0 : Math.round(span(r, 1, 3)), chipping: within(range, r, [0, 0.35], [0, 0.8]), rust: within(range, r, [0, 0.3], [0, 0.85]), scratches: within(range, r, [0, 0.5], [0, 0.9]), gloss: within(range, r, [0.35, 0.6], [0.2, 0.85])};
    const metalReveal = toOklch(reveal)[1] < 0.03 ? 0.6 : 0;
    return {colors: [main, slot(), slot(), reveal, RUST(r)], tile: 1.2, bake: {p: [t.panels, Math.round(span(r, 30, 60)), Math.round(span(r, 4, 9)), Math.round(span(r, 2, 6))], q: [t.chipping, t.rust, t.scratches, 0.012], v: 0}, ...respond(t.gloss, 0.1, 0.42, 0.9, 0, metalReveal, 0, 1), x: [0, 0, 0], edge: within(range, r, [0.1, 0.5], [0, 1]), keep: span(r, 0.05, 0.25), traits: t};
  },
  bare_metal(r, range) {
    const base = range === "wide" ? pickOf(r, [[0.6, 0.78, 0, 0.02, 220, 260], [0.68, 0.76, 0.07, 0.11, 75, 95], [0.58, 0.68, 0.08, 0.12, 45, 60]]) : [0.62, 0.8, 0, 0.012, 225, 255];
    const metal = () => anyTone(r, [base[0], base[1]], [base[2], base[3]], [base[4], base[5]]);
    const t = {brush: within(range, r, [0.3, 0.8], [0, 1]), rust: within(range, r, [0, 0.2], [0, 0.6]), scratches: within(range, r, [0, 0.6], [0, 1]), roughness: within(range, r, [0.25, 0.5], [0.12, 0.65])};
    return {colors: [metal(), metal(), metal(), scaled(metal(), 0.85), RUST(r)], tile: 1, bake: {p: [Math.round(span(r, 2, 6)), Math.round(span(r, 120, 400)), Math.round(span(r, 2, 6)), Math.round(span(r, 2, 5))], q: [t.brush, t.rust, t.scratches, 0], v: 0}, ...respond(t.roughness, 0.08, t.roughness + 0.2, 0.88, span(r, 0.85, 1), 0.85, 0.1, 0.8), x: [0, 0, 0], edge: within(range, r, [0.1, 0.4], [0, 0.8]), keep: span(r, 0.05, 0.2), traits: t};
  },
  galvanised(r, range) {
    const zinc = () => anyTone(r, [0.68, 0.82], [0.004, 0.018], [200, 250]);
    const t = {spangle: Math.round(within(range, r, [30, 90], [15, 140])), whiteRust: within(range, r, [0, 0.4], [0, 0.85]), roughness: within(range, r, [0.32, 0.55], [0.2, 0.7])};
    return {colors: [zinc(), zinc(), zinc(), anyTone(r, [0.86, 0.92], [0, 0.012], [90, 120]), RUST(r)], tile: 1, bake: {p: [t.spangle, Math.round(span(r, 3, 8)), 0, 0], q: [t.whiteRust, 0, 0, 0], v: 0}, ...respond(t.roughness, 0.12, 0.9, 0.9, span(r, 0.6, 0.85), 0.05, 0.1, 0.6), x: [0, 0, 0], edge: within(range, r, [0.05, 0.3], [0, 0.7]), keep: span(r, 0.05, 0.2), traits: t};
  },
  rubber(r, range) {
    const hue = r() * 360;
    const dark = () => range === "wide" ? anyTone(r, [0.12, 0.4], [0, 0.08], [hue - 30, hue + 30]) : anyTone(r, [0.13, 0.24], [0, 0.015], [hue - 20, hue + 20]);
    const t = {stipple: Math.round(span(r, 60, 220)), tread: r() < 0.45 ? Math.round(span(r, 6, 24)) : 0, bloom: within(range, r, [0, 0.4], [0, 0.8])};
    return {colors: [dark(), dark(), dark(), anyTone(r, [0.42, 0.55], [0, 0.012], [60, 120]), dark()], tile: 0.5, bake: {p: [t.stipple, t.tread, 0, 0], q: [t.bloom, 0, 0, 0], v: 0}, ...respond(span(r, 0.8, 0.95), 0.05, 0.95, 0.9, 0, 0, 0, 0.7), x: [0, 0, 0], edge: within(range, r, [0, 0.25], [0, 0.6]), keep: span(r, 0.1, 0.3), traits: t};
  },
  plastic(r, range) {
    const wide = range === "wide";
    const main = wide ? anyTone(r, [0.3, 0.88], [0.04, 0.2]) : pickTone(r, PLASTICS);
    const slot = () => wide ? anyTone(r, [0.3, 0.88], [0.04, 0.2]) : r() < 0.3 ? pickTone(r, PLASTICS) : scaled(main, span(r, 0.92, 1.08));
    const t = {gloss: within(range, r, [0.3, 0.6], [0.12, 0.75]), ribs: r() < 0.4 ? Math.round(span(r, 8, 30)) : 0, scratches: within(range, r, [0, 0.5], [0, 0.9])};
    return {colors: [main, slot(), slot(), scaled(main, 0.75), scaled(main, 0.6)], tile: 1, bake: {p: [Math.round(span(r, 80, 240)), Math.round(span(r, 3, 8)), t.ribs, 0], q: [t.scratches, 0, 0, 0], v: 0}, ...respond(t.gloss, 0.1, t.gloss + 0.15, 0.7, 0, 0, 0, 0.6), x: [0, 0, 0], edge: within(range, r, [0, 0.3], [0, 0.7]), keep: span(r, 0.05, 0.25), traits: t};
  },
  wood(r, range) {
    const hue = within(range, r, [55, 80], [30, 100]), L = within(range, r, [0.48, 0.76], [0.3, 0.85]), C = within(range, r, [0.05, 0.1], [0.03, 0.15]);
    const species = () => tone(L + span(r, -0.05, 0.05), C, hue + span(r, -5, 5));
    const rows = Math.max(2, Math.round(2 / within(range, r, [0.08, 0.22], [0.05, 0.35])));
    const t = {species: Math.round(hue), lightness: L, plankWidth: 2 / rows, plankLength: r() < 0.5 ? 0 : Math.round(span(r, 1, 3)), grain: within(range, r, [0.3, 0.7], [0.2, 0.95]), knots: within(range, r, [0.1, 0.5], [0, 0.9]), varnish: within(range, r, [0.45, 0.85], [0.3, 0.95])};
    return {colors: [species(), species(), species(), tone(L - span(r, 0.1, 0.2), C + 0.01, hue - 4), tone(span(r, 0.25, 0.35), C * 0.8, hue - 8)], tile: 2, bake: {p: [rows, Math.round(span(r, 25, 90)), Math.round(span(r, 150, 400)), Math.round(span(r, 2, 6))], q: [t.grain, t.plankLength, span(r, 0.5, 2), within(range, r, [0.05, 0.3], [0.05, 0.6])], v: t.knots}, ...respond(t.varnish, 0.12, t.varnish + 0.05, 0.9, 0, 0, 0, 1), x: [0, 0, 0], edge: within(range, r, [0.05, 0.4], [0, 0.8]), keep: span(r, 0.05, 0.25), traits: t};
  },
  cardboard(r, range) {
    const wide = range === "wide";
    const kraft = () => wide ? anyTone(r, [0.45, 0.85], [0.02, 0.12], [40, 100]) : anyTone(r, [0.58, 0.72], [0.05, 0.08], [62, 75]);
    const tape = wide ? anyTone(r, [0.3, 0.92], [0, 0.16]) : pickTone(r, [[0.62, 0.09, 70], [0.9, 0.01, 90], [0.66, 0.06, 75], [0.5, 0.11, 250]]);
    const t = {flute: Math.round(span(r, 60, 180)), tape: r() < 0.8 ? 1 : 0, tapeWidth: span(r, 0.024, 0.05), print: within(range, r, [0.1, 0.6], [0, 1]), crush: within(range, r, [0.1, 0.5], [0, 0.9])};
    return {colors: [kraft(), kraft(), kraft(), tape, anyTone(r, [0.15, 0.3], [0, 0.04])], tile: 0.8, bake: {p: [t.flute, Math.round(span(r, 3, 8)), 0, 0], q: [t.print, t.crush, 0, 0], v: 0}, ...respond(span(r, 0.82, 0.95), 0.06, 0.38, 0.85, 0, 0, 0, 0.5), x: [t.tape, t.tapeWidth, span(r, -0.04, 0.04)], edge: t.crush, keep: span(r, 0.05, 0.25), traits: t};
  },
  concrete(r, range, context) {
    const variants = context.outdoor ? [["asphalt", 5], ["bare", 3], ["sealed", 1]] : context.floor ? [["bare", 4], ["sealed", 4], ["polished", 2], ["epoxy", 3]] : [["bare", 6], ["sealed", 2]];
    const variant = weighted(r, variants);
    const hue = span(r, 70, 250);
    let base, gloss, aggregate;
    if (variant === "asphalt") { base = () => anyTone(r, [0.2, 0.3], [0, 0.008], [hue, hue]); gloss = span(r, 0.8, 0.95); aggregate = 0.75; }
    else if (variant === "epoxy") { base = range === "wide" ? (() => anyTone(r, [0.35, 0.8], [0.02, 0.15])) : (() => pickTone(r, EPOXY, [0.02, 0.005, 3])); gloss = span(r, 0.2, 0.4); aggregate = 0.05; }
    else { const L = within(range, r, [0.58, 0.72], [0.4, 0.85]), C = within(range, r, [0.002, 0.008], [0, 0.05]); base = () => tone(L + span(r, -0.02, 0.02), C, hue); gloss = variant === "polished" ? span(r, 0.22, 0.35) : variant === "sealed" ? span(r, 0.45, 0.62) : span(r, 0.72, 0.92); aggregate = variant === "polished" ? 0.45 : 0.2; }
    const t = {variant, joints: context.floor && variant !== "asphalt" ? within(range, r, [4, 6], [2.5, 8]) : 0, patches: within(range, r, [0.05, 0.25], [0, 0.6]), cracks: within(range, r, [0, 0.35], [0, 1]), stains: within(range, r, [0.1, 0.5], [0, 1]), aggregate, gloss};
    const first = base();
    return {colors: [first, base(), base(), scaled(first, span(r, 1.08, 1.2)), scaled(first, span(r, 0.62, 0.78))], tile: 2, bake: {p: [Math.round(span(r, 70, 130)), Math.round(span(r, 2, 6)), Math.round(span(r, 1, 3)), 0], q: [aggregate, t.cracks, t.stains, variant === "epoxy" ? 1 : 0], v: variant === "asphalt" ? 1 : 0}, ...respond(gloss, 0.15, gloss + 0.05, Math.min(0.95, gloss + 0.15), 0, 0, 0, variant === "epoxy" ? 0.3 : 1), x: [t.joints, t.patches, 0], edge: within(range, r, [0.05, 0.3], [0, 0.6]), keep: span(r, 0.05, 0.2), traits: t};
  },
  masonry(r, range) {
    const kind = range === "wide" ? pickOf(r, ["brick", "block", "painted", "glazed"]) : weighted(r, [["brick", 3], ["block", 4], ["painted", 4]]);
    const face = kind === "brick" ? () => anyTone(r, [0.38, 0.55], [0.06, 0.11], [30, 50]) : kind === "block" ? () => anyTone(r, [0.6, 0.78], [0.004, 0.015], [60, 100]) : kind === "painted" ? () => pickTone(r, BLOCK_PAINT, [0.02, 0.005, 3]) : () => anyTone(r, [0.4, 0.9], [0.04, 0.16]);
    const len = kind === "brick" ? 0.22 : 0.4, height = kind === "brick" ? 0.075 : 0.2;
    const cols = Math.max(1, Math.round(2 / (len * span(r, 0.9, 1.15)))), bond = kind === "brick" ? 0.5 : pickOf(r, [0.5, 0.5, 0]);
    let rows = Math.max(2, Math.round(2 / (height * span(r, 0.9, 1.15))));
    if (bond > 0 && rows % 2) rows += 1;
    const t = {kind, cols, rows, mortar: span(r, 0.006, 0.012), bond, variation: within(range, r, [0.1, 0.45], [0.1, 0.9])};
    return {colors: [face(), face(), face(), anyTone(r, [0.6, 0.78], [0.004, 0.015], [60, 100]), scaled(face(), span(r, 0.75, 0.9))], tile: 2, bake: {p: [cols, rows, t.mortar, 0], q: [bond, t.variation, kind === "painted" ? 1 : 0, 0], v: 0}, ...respond(span(r, 0.82, 0.95), 0.08, 0.95, 0.85, 0, 0, 0, 1), x: [0, 0, 0], edge: within(range, r, [0.05, 0.3], [0, 0.7]), keep: span(r, 0.05, 0.2), traits: t};
  },
  fabric(r, range) {
    const hue = r() * 360;
    const thread = () => range === "wide" ? anyTone(r, [0.3, 0.8], [0.03, 0.16], [hue - 50, hue + 50]) : anyTone(r, [0.3, 0.62], [0.004, 0.045], [hue - 25, hue + 25]);
    const t = {threads: Math.round(span(r, 30, 90)), weave: r() < 0.5 ? "plain" : "twill"};
    return {colors: [thread(), thread(), thread(), thread(), scaled(thread(), 0.6)], tile: 0.3, bake: {p: [t.threads, Math.round(span(r, 40, 120)), 0, 0], q: [t.weave === "plain" ? 0 : 1, 0, 0, 0], v: 0}, ...respond(span(r, 0.88, 0.98), 0.04, 0.95, 0.95, 0, 0, 0, 0.6), x: [0, 0, 0], edge: within(range, r, [0, 0.2], [0, 0.5]), keep: span(r, 0.05, 0.25), traits: t};
  },
  glass(r, range) {
    const tint = () => anyTone(r, [0.75, 0.95], [0, range === "wide" ? 0.06 : 0.025], [150, 230]);
    const t = {dirt: within(range, r, [0, 0.4], [0, 0.8]), roughness: span(r, 0.04, 0.2)};
    return {colors: [tint(), tint(), tint(), tint(), anyTone(r, [0.22, 0.32], [0, 0.03])], tile: 1, bake: {p: [Math.round(span(r, 2, 6)), 0, 0, 0], q: [t.dirt, 0, 0, 0], v: 0}, ...respond(t.roughness, 0.1, 0.3, 0.8, span(r, 0, 0.15), 0, 0, 0.2), x: [0, 0, 0], edge: 0, keep: span(r, 0.2, 0.5), traits: t};
  },
  emissive(r, range) {
    const glow = () => range === "wide" ? anyTone(r, [0.75, 0.95], [0.04, 0.18]) : anyTone(r, [0.86, 0.96], [0, 0.03], [60, 250]);
    const t = {intensity: within(range, r, [1, 2], [0.6, 3.2]), led: Math.round(span(r, 8, 30)), pattern: r()};
    return {colors: [glow(), glow(), glow(), glow(), glow()], tile: 0.5, bake: {p: [t.led, 0, 0, 0], q: [t.pattern, 0, 0, 0], v: 0}, ...respond(0.4, 0, 0.4, 0.4, 0, 0, 0, 0), x: [t.intensity, 0, 0], edge: 0, keep: span(r, 0.1, 0.3), traits: t};
  },
  hazard(r, range) {
    const pair = range === "wide" ? [[span(r, 0.4, 0.9), span(r, 0.08, 0.18), r() * 360], [span(r, 0.15, 0.95), span(r, 0, 0.05), r() * 360]] : pickOf(r, [[[0.82, 0.15, 95], [0.18, 0, 0]], [[0.82, 0.15, 95], [0.18, 0, 0]], [[0.52, 0.16, 28], [0.94, 0, 0]], [[0.58, 0.13, 150], [0.94, 0, 0]]]);
    const t = {stripes: Math.round(span(r, 4, 10)), angle: Math.floor(r() * 4), wear: within(range, r, [0, 0.45], [0, 0.85])};
    const first = tone(...pair[0]);
    return {colors: [first, first, first, tone(...pair[1]), anyTone(r, [0.28, 0.45], [0, 0.01])], tile: 1, bake: {p: [t.stripes, t.angle, 0, 0], q: [t.wear, 0, 0, 0], v: 0}, ...respond(span(r, 0.45, 0.7), 0.05, 0.5, 0.8, 0, 0, 0, 0.5), x: [0, 0, 0], edge: within(range, r, [0.1, 0.4], [0, 0.8]), keep: span(r, 0.02, 0.12), traits: t};
  },
  label(r, range, context) {
    const paper = range === "wide" ? anyTone(r, [0.6, 0.96], [0, 0.14]) : pickTone(r, PAPERS, [0.01, 0.005, 2]);
    const ink = range === "wide" ? anyTone(r, [0.15, 0.4], [0, 0.12]) : pickTone(r, INKS, [0.02, 0.005, 2]);
    const t = {lines: Math.round(span(r, 4, 9)), fill: span(r, 0.45, 1), glyph: (context.glyph ?? Math.floor(r() * 9973)) % 9973};
    return {colors: [paper, paper, paper, ink, ink], tile: 0.5, bake: {p: [t.lines, Math.round(span(r, 10, 22)), 0, 0], q: [t.fill, 0, 0, 0], v: t.glyph}, ...respond(span(r, 0.6, 0.85), 0.02, 0.6, 0.6, 0, 0, 0, 0.2), x: [0, 0, 0], edge: 0, keep: span(r, 0.02, 0.12), traits: t};
  },
};

export const ROLE_FAMILIES = Object.freeze({
  any: FAMILIES.map(f => [f, 1]),
  body: [["wood", 22], ["cardboard", 18], ["plastic", 16], ["painted_metal", 16], ["galvanised", 8], ["fabric", 4], ["bare_metal", 6], ["concrete", 2], ["rubber", 2]],
  metal: [["bare_metal", 4], ["galvanised", 3], ["painted_metal", 3]],
  dark: [["rubber", 5], ["plastic", 3], ["wood", 2]],
  trim: [["painted_metal", 5], ["hazard", 1.5], ["wood", 2], ["plastic", 1.5]],
  wall: [["masonry", 30], ["concrete", 25], ["painted_metal", 25], ["galvanised", 10], ["wood", 4]],
  structure: [["painted_metal", 5], ["galvanised", 3], ["bare_metal", 2], ["hazard", 1]],
  lane: [["hazard", 1], ["painted_metal", 1]],
  fixture: [["emissive", 1]],
  sign: [["label", 1]],
  rack: [["painted_metal", 6], ["galvanised", 3], ["bare_metal", 1]],
  beam: [["painted_metal", 1]],
  deck: [["galvanised", 4], ["wood", 3], ["painted_metal", 2]],
  cargo: [["cardboard", 6], ["wood", 2], ["plastic", 2], ["fabric", 1]],
  pallet: [["wood", 7], ["plastic", 2], ["painted_metal", 1]],
  machine: [["painted_metal", 6], ["bare_metal", 2], ["plastic", 2]],
  barrier: [["hazard", 3], ["painted_metal", 1], ["galvanised", 1]],
  container: [["painted_metal", 5], ["galvanised", 2]],
  office: [["wood", 4], ["plastic", 3], ["fabric", 2], ["painted_metal", 2]],
});

export const FLOOR_FAMILIES = Object.freeze({
  plausible: {indoor: [["concrete", 1]], office: [["fabric", 4], ["wood", 2], ["concrete", 2], ["plastic", 1]], yard: [["concrete", 4], ["masonry", 1]]},
  wide: {indoor: [["concrete", 40], ["masonry", 10], ["wood", 10], ["rubber", 8], ["painted_metal", 10], ["fabric", 5], ["plastic", 5], ["galvanised", 4]], office: [["fabric", 3], ["wood", 3], ["concrete", 2], ["plastic", 2], ["rubber", 1]], yard: [["concrete", 4], ["masonry", 2], ["rubber", 1]]},
});

export function mint(seed, options = {}) {
  seed >>>= 0;
  const range = options.range === "wide" ? "wide" : "plausible";
  const r = rng(hash(seed, "mint", range));
  let family = FAMILIES.includes(options.family) ? options.family : null;
  const context = {role: options.role ?? "", floor: options.role === "floor", outdoor: options.zone === "yard", glyph: options.glyph ?? null};
  if (!family && options.role === "floor") {
    const group = options.zone === "office" ? "office" : options.zone === "yard" ? "yard" : "indoor";
    family = weighted(r, FLOOR_FAMILIES[range][group]);
  }
  if (!family) family = weighted(r, ROLE_FAMILIES[options.role] ?? ROLE_FAMILIES.any);
  const made = FAMILY_MINT[family](r, range, context);
  const recipe = {seed, family, range, colors: made.colors, tile: made.tile, bake: made.bake, r: made.r, m: made.m, x: made.x, edge: made.edge, keep: made.keep, traits: made.traits, offset: [span(r, 0, 1), span(r, 0, 1)], key: ""};
  recipe.key = [family, range, seed, made.bake.v, context.floor ? 1 : 0, context.outdoor ? 1 : 0].join(":");
  return recipe;
}

export function palette(recipe) {
  return recipe.colors.map(c => c.map(v => Math.round(v * 1e6) / 1e6));
}

const SCALES = Object.freeze({
  drift: {day: 9600, episode: 0, skin: 2400, instance: 1700, clean: 4800, wet: 3200, dry: 1100, spill: 1600, sign: 960, flick: 160, wear: 19200, haze: 2400},
  episodic: {day: 9600, episode: 2400, skin: 0, instance: 0, clean: 4800, wet: 3200, dry: 1100, spill: 1600, sign: 960, flick: 160, wear: 19200, haze: 2400},
  demo: {day: 480, episode: 480, skin: 48, instance: 36, clean: 240, wet: 200, dry: 70, spill: 110, sign: 40, flick: 16, wear: 960, haze: 120},
});

export const ZONE_KINDS = Object.freeze({
  room: {grade: [0.95, 1.1], fixtures: [0.8, 1.4], spacing: [3, 4], height: [2.6, 4.2], wet: 0.4, dirt: [0.1, 0.6], tyres: [0.1, 0.5], marking: 0},
  racking: {grade: [0.6, 0.9], fixtures: [1.2, 2.2], spacing: [3.5, 5], height: [6.5, 8.5], wet: 0.2, dirt: [0.2, 0.7], tyres: [0.4, 0.9], marking: 1},
  staging: {grade: [0.8, 1.05], fixtures: [1.2, 2.2], spacing: [3.5, 5], height: [5, 7.5], wet: 0.35, dirt: [0.3, 0.8], tyres: [0.5, 1], marking: 1},
  loading: {grade: [0.8, 1.1], fixtures: [0.8, 1.6], spacing: [4, 6], height: [5, 7], wet: 0.7, dirt: [0.4, 0.9], tyres: [0.6, 1], marking: 3},
  loading_bay: {grade: [0.85, 1.15], fixtures: [0.6, 1.3], spacing: [3, 4], height: [4.5, 6], wet: 0.8, dirt: [0.5, 1], tyres: [0.7, 1], marking: 3},
  workshop: {grade: [0.95, 1.2], fixtures: [1.6, 2.6], spacing: [2.5, 3.5], height: [3.5, 5.5], wet: 0.3, dirt: [0.4, 0.9], tyres: [0.1, 0.4], marking: 1},
  office: {grade: [0.9, 1.15], fixtures: [1.4, 2.2], spacing: [2.2, 3], height: [2.6, 3.2], wet: 0.05, dirt: [0, 0.25], tyres: [0, 0.05], marking: 0},
  corridor: {grade: [0.75, 1], fixtures: [1, 1.8], spacing: [3, 4.5], height: [2.8, 4], wet: 0.2, dirt: [0.1, 0.5], tyres: [0.1, 0.4], marking: 4},
  yard: {grade: [0.95, 1.2], fixtures: [0.4, 0.9], spacing: [6, 9], height: [6, 9], wet: 0.8, dirt: [0.3, 0.9], tyres: [0.5, 1], marking: 5},
});
export const ZONE_ALIAS = Object.freeze({offices: "office", loading_dock: "loading", dock: "loading", site: "corridor", hall: "corridor", outdoor: "yard"});
export const zoneKind = kind => kind in ZONE_KINDS ? kind : ZONE_ALIAS[kind] ?? "corridor";

function lastEvent(seed, t, period, salt) {
  const k = Math.floor(t / period);
  for (let j = k; j >= k - 1; j--) {
    const at = j * period + unit(hash(seed, salt, j)) * period * 0.7;
    if (at <= t) return {at, j};
  }
  return {at: (k - 1) * period, j: k - 1};
}

function noise1(seed, x) {
  const i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f);
  return mixNum(unit(hash(seed, i)), unit(hash(seed, i + 1)), u);
}

export function scales(mode) {
  return SCALES[mode] ?? SCALES.drift;
}

export const rangeOf = (mode, range) => range === "wide" || range === "plausible" ? range : MODE_RANGE[mode] ?? "plausible";

export function look(seed, tick, mode = "drift", over = null, range = null, sky = null) {
  seed >>>= 0;
  tick = Math.max(0, Math.floor(Number(tick) || 0));
  if (!(mode in SCALES)) return {seed, tick, mode: "plain", range: "plausible", plain: true};
  range = rangeOf(mode, range);
  const wide = range === "wide";
  const S = SCALES[mode];
  const episode = S.episode ? Math.floor(tick / S.episode) : 0;
  const es = hash(seed, episode, "episode");
  const er = rng(es);
  const sunK = span(er, 3800, 6200);
  const bankK = wide ? span(er, 2200, 9000) : pickOf(er, [4000, 5000, 5000, 5700, 6500]);
  const skyK = wide ? span(er, 5000, 15000) : span(er, 7000, 10000);
  const exposure = wide ? span(er, 0.7, 1.3) : span(er, 0.88, 1.12);
  const hazeBase = er() ** 2 * (wide ? 0.014 : 0.005), dayOffset = er(), azimuth0 = er() * TAU;
  const day = (tick / S.day + dayOffset) % 1;
  const elevation = Math.sin((day - 0.25) * TAU);
  const daylight = smooth(-0.1, 0.3, elevation);
  const az = mixNum(azimuth0 + 0.6, azimuth0 + (day - 0.5) * Math.PI, daylight);
  const el = mixNum(1.22, Math.min(1.15, Math.max(0.38, Math.asin(Math.max(0, elevation)) * 0.9 + 0.32)), daylight);
  const sunKelvin = mixNum(bankK, mixNum(2600, sunK, smooth(0, 0.5, elevation)), daylight);
  const skyKelvin = mixNum(bankK, skyK, daylight);
  const out = {
    seed, tick, mode, range, episode, plain: false, day, daylight, exposure,
    sun: {dir: [Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az)], kelvin: sunKelvin, intensity: mixNum(0.85, 1.4 + 1.2 * Math.max(0, elevation), daylight) * exposure},
    hemi: {kelvin: skyKelvin, intensity: mixNum(0.6, 1.6, daylight) * exposure, ground: 0.55},
    haze: {density: hazeBase * (0.35 + 1.3 * noise1(hash(es, "haze"), tick / S.haze)), falloff: 0.35},
    sign: {glyph: hash(es, Math.floor(tick / S.sign), "sign") % 9973},
  };
  if (sky) applySky(out, skyState(sky, tick, over?.sky ?? null));
  applyGlobal(out, over);
  out.sun.color = kelvin(out.sun.kelvin);
  out.hemi.sky = kelvin(out.hemi.kelvin);
  out.hemi.groundColor = kelvin(4800).map(v => v * out.hemi.ground);
  out.haze.color = mixRgb(out.hemi.sky, out.sun.color, 0.4).map(v => v * (0.18 * (out.nightLight ?? 1) + 0.42 * out.daylight) * out.exposure);
  return out;
}

export const SHADOW_FLOOR = 0.24;

function skyLightDirection(sun) {
  const s = Math.sin(sun.elevation);
  const day = sunVector({elevation: Math.max(sun.elevation, SHADOW_FLOOR), azimuth: sun.azimuth});
  const moon = sunVector({elevation: 0.8, azimuth: sun.azimuth + Math.PI});
  const t = smooth(-0.1, 0, s);
  const v = day.map((d, i) => moon[i] + (d - moon[i]) * t);
  const length = Math.hypot(...v) || 1;
  return v.map(c => c / length);
}

function applySky(out, state) {
  const s = Math.sin(state.sun.elevation), cloud = state.cloud;
  const sunUp = smooth(-0.02, 0.22, s) * (0.6 + 0.4 * Math.min(1, Math.max(0, s) / 0.7));
  const moonUp = 1 - smooth(-0.12, 0, s);
  const sunKelvin = mixNum(1900 + 3900 * smooth(-0.02, 0.6, s), 6500, cloud * 0.7), night = mixNum(nightLight(state), 1, state.daylight);
  out.day = state.hour / 24;
  out.daylight = state.daylight;
  out.sun.dir = skyLightDirection(state.sun);
  out.sun.kelvin = mixNum(9500, sunKelvin, smooth(-0.06, 0.02, s));
  out.sun.intensity = (2.7 * sunUp * (1 - 0.8 * cloud) + 0.3 * night * moonUp * (1 - 0.7 * cloud)) * out.exposure;
  out.hemi.kelvin = mixNum(12000, mixNum(8500, 6800, cloud), state.daylight);
  out.hemi.intensity = (0.42 * night + 1.18 * state.daylight * (1 - 0.1 * cloud) + 2.2 * state.flash) * out.exposure;
  out.nightLight = night;
  out.sky = state;
  out.skyColours = skyColours(state);
}

function applyGlobal(out, over) {
  if (!over) return;
  if (over.daylight != null) out.daylight = over.daylight;
  if (over.exposure != null) { const k = over.exposure / out.exposure; out.exposure = over.exposure; out.sun.intensity *= k; out.hemi.intensity *= k; }
  if (over.sunIntensity != null) out.sun.intensity = over.sunIntensity;
  if (over.sunKelvin != null) out.sun.kelvin = over.sunKelvin;
  if (over.sunElevation != null) { const az = Math.atan2(out.sun.dir[2], out.sun.dir[0]), el = over.sunElevation; out.sun.dir = [Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az)]; }
  if (over.skyKelvin != null) out.hemi.kelvin = over.skyKelvin;
  if (over.hemiIntensity != null) out.hemi.intensity = over.hemiIntensity;
  if (over.haze != null) out.haze.density = over.haze;
  if (over.glyph != null) out.sign.glyph = over.glyph;
}

export function zoneLook(seed, tick, mode, index, kind = "room", over = null, range = null) {
  seed >>>= 0;
  tick = Math.max(0, Math.floor(Number(tick) || 0));
  range = rangeOf(mode, range);
  const wide = range === "wide";
  const S = scales(mode);
  const K = ZONE_KINDS[zoneKind(kind)];
  const episode = S.episode ? Math.floor(tick / S.episode) : 0;
  const zs = hash(seed, episode, index, "zone");
  const zr = rng(zs);
  const phase = unit(hash(seed, index, "zone-phase"));
  const fixtureKelvin = wide ? span(zr, 2200, 9000) : pickOf(zr, [4000, 4000, 5000, 5000, 5000, 5700, 6500]) + span(zr, -150, 150);
  const gradeKelvin = wide ? span(zr, 3000, 9000) : span(zr, 5200, 6800);
  const grade = wide ? [K.grade[0] * 0.6, K.grade[1] * 1.3] : K.grade;
  const level = span(zr, grade[0], grade[1]) * (0.9 + 0.2 * noise1(hash(zs, "grade"), tick / (S.haze * 2) + phase * 7));
  const clean = lastEvent(zs, tick + phase * S.clean, S.clean, "clean");
  const dustMax = span(zr, 0.15, wide ? 1 : 0.7), dirtBase = span(zr, K.dirt[0], K.dirt[1]), tyreMax = span(zr, K.tyres[0], K.tyres[1]);
  const wetEvent = lastEvent(zs, tick + phase * S.wet, S.wet, "wet");
  const wetPeak = unit(hash(zs, wetEvent.j, "wet-peak")) < K.wet ? span(rng(hash(zs, wetEvent.j, "wet-amount")), 0.45, 1) : 0;
  const wet = wetPeak * Math.exp(-(tick + phase * S.wet - wetEvent.at) / S.dry);
  const wear = ((tick / S.wear) + phase) % 1;
  const spills = [];
  for (let i = 0; i < 4; i++) {
    const ev = lastEvent(zs, tick, S.spill * (1 + i * 0.37), "spill" + i);
    const sr = rng(hash(zs, i, ev.j, "spill"));
    const life = S.spill * span(sr, 1.1, 2.4), age = tick - ev.at, present = sr() < (wide ? 0.7 : 0.35);
    spills.push({u: sr(), v: sr(), radius: span(sr, 0.18, wide ? 0.7 : 0.45), amount: present && age < life ? smooth(0, life * 0.06, age) * (1 - smooth(life * 0.45, life, age)) : 0});
  }
  const laneChoices = wide ? [[span(zr, 0.5, 0.95), span(zr, 0.05, 0.18), zr() * 360]] : [[0.84, 0.15, 95], [0.84, 0.15, 95], [0.94, 0.005, 95], [0.6, 0.12, 150], [0.55, 0.1, 250]];
  const out = {
    index, kind, range, seed: zs % 100003,
    grade: {kelvin: gradeKelvin, level},
    fixtures: {kelvin: fixtureKelvin, intensity: span(zr, K.fixtures[0], K.fixtures[1]), spacing: span(zr, K.spacing[0], K.spacing[1]), height: span(zr, K.height[0], K.height[1]), off: span(zr, 0, wide ? 0.2 : 0.06), flicker: span(zr, 0, wide ? 0.3 : 0.04) * (mode === "demo" ? 2 : 1), period: S.flick * 10},
    env: {dust: dustMax * smooth(0, S.clean * 0.9, tick + phase * S.clean - clean.at), dirt: dirtBase * (0.6 + 0.4 * noise1(hash(zs, "dirt"), tick / (S.clean * 1.7))), wet},
    floor: {puddles: Math.min(1, wet * 1.15), tyres: tyreMax * (0.4 + 0.6 * wear), lane: Math.min(1, span(zr, 0, 0.4) + 0.6 * wear), marking: K.marking, spacing: span(zr, 2, 3.2), spills},
    lane: pickOf(zr, laneChoices),
  };
  overrideZone(out, over);
  out.grade.tint = kelvin(out.grade.kelvin);
  out.fixtures.color = kelvin(out.fixtures.kelvin);
  out.laneColor = tone(...out.lane);
  return out;
}

function overrideZone(out, over) {
  if (!over) return;
  const keys = [["gradeLevel", "grade", "level"], ["gradeKelvin", "grade", "kelvin"], ["fixtureKelvin", "fixtures", "kelvin"], ["fixtureIntensity", "fixtures", "intensity"], ["fixtureOff", "fixtures", "off"], ["fixtureFlicker", "fixtures", "flicker"], ["dust", "env", "dust"], ["dirt", "env", "dirt"], ["wet", "env", "wet"], ["puddles", "floor", "puddles"], ["tyres", "floor", "tyres"], ["lane", "floor", "lane"]];
  for (const [key, group, field] of keys) if (over[key] != null) out[group][field] = over[key];
  if (over.spills != null) out.floor.spills = out.floor.spills.map((s, i) => ({...s, amount: over.spills, radius: over.spills > 0 ? 0.7 : s.radius, u: (i + 0.5) / 4, v: ((i * 3) % 4 + 0.5) / 4}));
}

export function zoneSkin(seed, tick, mode, zone, part) {
  const S = scales(mode);
  const episode = S.episode ? Math.floor(tick / S.episode) : 0;
  if (!S.skin) return hash(seed, episode, zone, part, "skin");
  const off = unit(hash(seed, zone, part, "skin-offset")) * S.skin;
  return hash(seed, episode, zone, part, Math.floor((tick + off) / S.skin), "skin");
}

const GOLDEN = 0.6180339887;
export const SKIN_GROUPS = 2;
const CYCLES = 4096;

export function instanceTraits(seed, tick, mode, id) {
  const S = scales(mode);
  const episode = S.episode ? Math.floor(tick / S.episode) : 0;
  const es = hash(seed, episode, "episode");
  const r = rng(hash(es, id, "object"));
  return {seed: unit(hash(es, id, "instance")), slot: unit(hash(es, id, "slot")), dirt: span(r, 0.4, 1.3), phase: unit(hash(seed, id, "wear-phase")), scuff: r(), wet: span(r, 0.5, 1.1), edge: span(r, 0.2, 1), fade: r()};
}

export function timeUniforms(tick, mode) {
  const S = scales(mode);
  const period = S.instance || 0;
  return {wear: fract(tick / S.wear), tickMod: period ? tick % period : 0, cycle: period ? Math.floor(tick / period) % CYCLES : 0, period};
}

export function objectState(seed, tick, mode, id, over = null) {
  const a = instanceTraits(seed, tick, mode, id), u = timeUniforms(tick, mode);
  const k = u.period ? (u.cycle + Math.floor((u.tickMod + a.phase * u.period) / u.period)) % CYCLES : 0;
  const age = fract(u.wear + a.phase);
  const state = {seed: fract(a.seed + GOLDEN * k), slot: a.slot, dirt: a.dirt, fade: Math.min(1, a.fade * 0.5 + 0.5 * age), scuffs: Math.min(1, a.scuff * 0.4 + 0.7 * age), wet: a.wet, edge: a.edge};
  if (over) for (const key of ["fade", "scuffs", "dirt", "wet", "edge"]) if (over[key] != null) state[key] = over[key];
  return state;
}

export const RANGES = Object.freeze({
  sunIntensity: [0.6, 3.25], hemiIntensity: [0.41, 2], sunKelvin: [2300, 6500], skyKelvin: [2700, 15000], exposure: [0.7, 1.3], haze: [0, 0.025], sunElevation: [0.38, 1.22],
  gradeLevel: [0.36, 1.56], gradeKelvin: [3000, 9000], fixtureKelvin: [2200, 9000], fixtureIntensity: [0, 3], fixtureOff: [0, 1], fixtureFlicker: [0, 1],
  dust: [0, 1], dirt: [0, 1], wet: [0, 1], puddles: [0, 1], tyres: [0, 1], lane: [0, 1], spills: [0, 1], fade: [0, 1], scuffs: [0, 1], edge: [0, 1],
});

export const EXTREMES = Object.freeze([
  ...Object.entries(RANGES).flatMap(([key, [lo, hi]]) => [{name: key + " min", over: {[key]: lo}}, {name: key + " max", over: {[key]: hi}}]),
  {name: "all max", over: Object.fromEntries(Object.entries(RANGES).map(([k, [, hi]]) => [k, hi]))},
  {name: "all min", over: Object.fromEntries(Object.entries(RANGES).map(([k, [lo]]) => [k, lo]))},
  {name: "night dim", over: {daylight: 0, sunIntensity: 0.6, hemiIntensity: 0.41, gradeLevel: 0.36, fixtureOff: 1, haze: 0.025}},
  {name: "noon glare", over: {daylight: 1, sunIntensity: 3.25, hemiIntensity: 2, gradeLevel: 1.56, exposure: 1.3, fixtureIntensity: 3, sunKelvin: 6500, skyKelvin: 15000}},
  {name: "warm wet", over: {sunKelvin: 2300, skyKelvin: 2700, fixtureKelvin: 2200, gradeKelvin: 3000, wet: 1, puddles: 1, spills: 1}},
  {name: "cold dusty", over: {sunKelvin: 6500, skyKelvin: 15000, fixtureKelvin: 9000, gradeKelvin: 9000, dust: 1, dirt: 1, fade: 1, scuffs: 1}},
]);

const GLSL_HASH = `
uvec3 lwPcg(uvec3 v){v=v*1664525u+1013904223u;v.x+=v.y*v.z;v.y+=v.z*v.x;v.z+=v.x*v.y;v^=v>>16u;v.x+=v.y*v.z;v.y+=v.z*v.x;v.z+=v.x*v.y;return v;}
vec3 lwH(vec3 p){return vec3(lwPcg(uvec3(ivec3(floor(p))+ivec3(1048576))))*(1.0/4294967296.0);}
`;

const GLSL_PERIODIC = `
${GLSL_HASH}
vec2 bG(vec2 i,vec2 P,float s){vec3 h=lwH(vec3(mod(i,P),s));float a=h.x*6.2831853;return vec2(cos(a),sin(a));}
float bN(vec2 t,vec2 P,float s){
vec2 p=t*P;vec2 i=floor(p),f=p-i,u=f*f*f*(f*(f*6.0-15.0)+10.0);
float a=dot(bG(i,P,s),f),b=dot(bG(i+vec2(1.0,0.0),P,s),f-vec2(1.0,0.0)),c=dot(bG(i+vec2(0.0,1.0),P,s),f-vec2(0.0,1.0)),d=dot(bG(i+vec2(1.0,1.0),P,s),f-vec2(1.0,1.0));
return 1.4*mix(mix(a,b,u.x),mix(c,d,u.x),u.y);
}
float bF(vec2 t,vec2 P,float s,int o){float sum=0.0,amp=0.5;for(int k=0;k<6;k++){if(k>=o)break;sum+=amp*bN(t,P,s+float(k)*17.0);P*=2.0;amp*=0.5;}return sum;}
`;

const GLSL_BAKE = `
uniform vec4 bP;
uniform vec4 bQ;
uniform vec4 bS;
uniform float bFam;
varying vec2 vT;
${GLSL_PERIODIC}
vec3 bC(vec2 t,vec2 P,float s){
vec2 p=t*P;vec2 i=floor(p),f=p-i;float d1=9.0,d2=9.0,id=0.0;
for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){vec2 g=vec2(float(x),float(y));vec3 h=lwH(vec3(mod(i+g,P),s+3.0));vec2 o=g+h.xy-f;float d=dot(o,o);if(d<d1){d2=d1;d1=d;id=h.z;}else if(d<d2){d2=d;}}
return vec3(sqrt(d1),sqrt(d2)-sqrt(d1),id);
}
float bL(float x,float w){float fw=max(fwidth(x),1e-5);float d=abs(fract(x+0.5)-0.5);return 1.0-smoothstep(w-fw,w+fw,d);}
float bScr(vec2 t,float s,float amount){
float a=bN(t,vec2(3.0,60.0),s+40.0),b=bN(t,vec2(60.0,3.0),s+41.0);
float m=bN(t,vec2(4.0),s+42.0)*0.5+0.5;
float line=max(1.0-smoothstep(0.0,0.05,abs(a)),1.0-smoothstep(0.0,0.05,abs(b)));
return line*smoothstep(1.0-amount*0.8,1.0,m+0.2);
}
float bGlyph(vec2 g,float seed,float fill){
vec2 cell=floor(g),f=fract(g);
vec3 rh=lwH(vec3(0.0,cell.y,seed));
float len=floor(4.0+rh.x*14.0);
if(cell.x<0.0||cell.x>=len||rh.y>fill)return 0.0;
vec2 q=(f-vec2(0.16,0.14))/vec2(0.68,0.72);
if(q.x<0.0||q.x>1.0||q.y<0.0||q.y>1.0)return 0.0;
vec2 b=floor(q*vec2(3.0,5.0));
vec3 h=lwH(vec3(cell.x*7.0+b.x,cell.y*11.0+b.y,seed));
vec3 gh=lwH(vec3(cell,seed+91.0));
return step(0.47,h.x)*step(0.12,gh.y);
}
void main(){
vec2 t=vT;float s=bS.x;int fam=int(bFam+0.5);
float lum=0.5,wb=0.0,wc=0.0,h=0.5;
if(fam<0){
}else if(fam==0){
float peel=bN(t,vec2(bP.y),s);
float g=bP.x>0.0?max(bL(t.x*bP.x,bQ.w*bP.x),bL(t.y*bP.x,bQ.w*bP.x)):0.0;
float cn=bF(t,vec2(bP.z),s+1.0,4)*0.5+0.5;
float chip=smoothstep(1.0-bQ.x*0.6,1.05-bQ.x*0.6,cn)*step(0.01,bQ.x);
float rn=bF(t,vec2(bP.w),s+2.0,4)*0.5+0.5;
float rust=clamp(bQ.y*(chip*1.2+0.3)*smoothstep(0.45,0.78,rn),0.0,1.0);
float sc=bScr(t,s,bQ.z);
lum=0.5+0.02*peel-g*0.16+sc*0.08;wb=chip*0.9;wc=rust;h=0.5+0.03*peel-g*0.4-chip*0.1+rust*rn*0.1-sc*0.05;
}else if(fam==1){
float br=bN(t,vec2(bP.x,bP.y),s);
float sm=bF(t,vec2(bP.z),s+1.0,4)*0.5+0.5;
float dn=bN(t,vec2(bP.w),s+2.0);
float rn=bF(t,vec2(3.0),s+3.0,4)*0.5+0.5;
float sc=bScr(t,s,bQ.z);
lum=0.5+0.05*br*bQ.x+sc*0.06;wb=smoothstep(0.45,0.9,sm)*0.7;wc=bQ.y*smoothstep(0.55,0.82,rn);h=0.5+br*0.04*bQ.x+dn*0.08;
}else if(fam==2){
vec3 c=bC(t,vec2(bP.x),s);
float wr=bQ.x*smoothstep(0.5,0.8,bF(t,vec2(bP.y),s+1.0,4)*0.5+0.5);
lum=0.42+0.16*c.z;wb=wr;h=0.5+(c.z-0.5)*0.06+wr*0.12;
}else if(fam==3){
float st=bN(t,vec2(bP.x),s);
float tr=bP.y>0.0?bL(t.x*bP.y,0.2):0.0;
float bl=bQ.x*smoothstep(0.35,0.8,bF(t,vec2(4.0),s+1.0,4)*0.5+0.5);
lum=0.5+0.04*st-tr*0.06;wb=bl;h=0.5+st*0.12+tr*0.35;
}else if(fam==4){
float mo=bN(t,vec2(bP.x),s);
float mt=bF(t,vec2(bP.y),s+1.0,4);
float rb=bP.z>0.0?bL(t.y*bP.z,0.16):0.0;
float sc=bScr(t,s,bQ.x);
lum=0.5+0.03*mt-rb*0.05+sc*0.07;wb=rb*0.5;h=0.5+mo*0.05+rb*0.3-sc*0.05;
}else if(fam==5){
float rows=max(bP.x,1.0);
float row=floor(t.y*rows),fy=fract(t.y*rows);
float gap=bL(t.y*rows,0.03);
float jn=0.0,seg=0.0;
vec3 ph=lwH(vec3(row,7.0,s));
if(bQ.y>0.0){float uu=t.x*bQ.y+ph.x;jn=bL(uu,0.004*bQ.y);seg=mod(floor(uu),bQ.y);}
vec3 pv=lwH(vec3(row,seg,s+5.0));
float warp=bN(vec2(t.x,fy*0.37),vec2(4.0,3.0),s+row*7.0);
float across=fy-0.5;
float rr=abs(across*0.7+(pv.y-0.5)*0.5+warp*bQ.z*0.08);
float ring=sin(rr*bP.y*6.2832);
float fib=bN(t,vec2(4.0,bP.z),s+2.0);
vec3 kn=bC(t,vec2(bP.w,max(1.0,floor(bP.w*rows*0.25))),s+3.0);
float knot=(1.0-smoothstep(0.06,0.14,kn.x))*step(1.0-bS.z*0.3,kn.z);
lum=0.5+(pv.x-0.5)*bQ.w*0.6+fib*0.04-max(gap,jn)*0.28;wb=smoothstep(-0.2,0.9,ring)*bQ.x;wc=knot*0.85;h=0.5-max(gap,jn)*0.45+fib*0.03+wb*0.03-knot*0.05;
}else if(fam==6){
float fl=sin(t.y*bP.x*6.2832);
float mt=bF(t,vec2(bP.y),s+1.0,4);
vec2 g=(t-vec2(0.1,0.6))*vec2(24.0,-12.0);
float ink=bGlyph(g,s,0.85)*step(0.0,t.x-0.1)*step(t.x,0.55)*step(0.35,t.y)*step(t.y,0.6)*step(0.3,bQ.x);
float cr=bQ.y*smoothstep(0.55,0.9,bF(t,vec2(3.0),s+2.0,4)*0.5+0.5);
lum=0.5+0.035*mt+fl*0.015-cr*0.1;wc=ink*0.85;h=0.5+fl*0.04+mt*0.05-cr*0.15;
}else if(fam==7){
vec3 ag=bC(t,vec2(bP.x),s);
float size=mix(0.1,0.3,bQ.x);
float stone=(1.0-smoothstep(size,size+0.1,ag.x))*step(1.0-bQ.x,ag.z);
float mt=bF(t,vec2(bP.y),s+1.0,5)*0.5+0.5;
vec3 pc=bC(t,vec2(bP.x*3.0),s+7.0);
float pores=(1.0-smoothstep(0.03,0.07,pc.x))*step(0.7,pc.z)*(1.0-bQ.w);
float ck=0.0;
if(bQ.y>0.0){vec3 cc=bC(t+vec2(bN(t,vec2(3.0),s+3.0),bN(t,vec2(3.0),s+4.0))*0.02,vec2(bP.z),s+2.0);ck=(1.0-smoothstep(0.004,0.012,cc.y))*smoothstep(1.0-bQ.y,1.1-bQ.y,bN(t,vec2(2.0),s+5.0)*0.5+0.5);}
float st=bQ.z*smoothstep(0.55,0.85,bF(t,vec2(2.0),s+6.0,4)*0.5+0.5);
if(bQ.w>0.5){stone*=0.15;mt=mix(0.5,mt,0.35);}
if(bS.z>0.5){stone=step(0.5,ag.z)*(1.0-smoothstep(0.25,0.4,ag.x));pores=0.0;}
float light=step(0.5,fract(ag.z*7.0));
lum=0.5+(mt-0.5)*0.3-pores*0.12-ck*0.3;wb=stone*light*(bS.z>0.5?0.7:0.35);wc=max(stone*(1.0-light)*0.35,st*0.45);h=0.5-ck*0.5+stone*0.12+mt*0.08-pores*0.2;
}else if(fam==8){
float cols=max(bP.x,1.0),rows=max(bP.y,1.0);
vec2 b=vec2(t.x*cols,t.y*rows);
float row=floor(b.y);
b.x+=bQ.x*row;
vec2 id=vec2(mod(floor(b.x),cols),row);
vec3 bh=lwH(vec3(id,9.0+s));
float mw=bP.z*cols*0.25,mh=bP.z*rows*0.25;
float joint=max(bL(b.x,mw),bL(b.y,mh));
float gr=bN(t,vec2(80.0),s+1.0);
lum=0.5+(bh.y-0.5)*0.3*bQ.y+gr*0.04;wb=joint;wc=bh.x*bQ.y*(1.0-bQ.z*0.8);h=0.5-joint*0.4+gr*0.06+(bh.z-0.5)*0.05;
}else if(fam==9){
vec2 w=t*bP.x;vec2 i=floor(w),f=w-i;
float over=bQ.x<0.5?mod(i.x+i.y,2.0):step(1.5,mod(i.x+i.y,3.0));
float th=mix(sin(f.y*3.1416),sin(f.x*3.1416),over);
float fz=bN(t,vec2(bP.y),s);
lum=0.42+0.12*th+0.03*fz;wb=over*0.5;h=0.5+th*0.25+fz*0.05;
}else if(fam==10){
float sm=bF(t,vec2(bP.x),s,4)*0.5+0.5;
lum=0.5-0.05*smoothstep(0.5,0.9,sm);wc=bQ.x*smoothstep(0.55,0.9,sm);h=0.5;
}else if(fam==11){
vec2 g=fract(t*bP.x)-0.5;
float led=1.0-smoothstep(0.2,0.32,length(g));
lum=mix(0.45,0.5*led+0.25,bQ.x);h=0.5;
}else if(fam==12){
float n=max(bP.x,1.0);int a=int(bP.y+0.5);
float x=a==0?(t.x+t.y)*n:a==1?(t.x-t.y)*n:a==2?t.y*n:t.x*n;
float fw=max(fwidth(x),1e-4);
float st=clamp((abs(fract(x)-0.5)-0.25)/fw+0.5,0.0,1.0);
float wn=bF(t,vec2(6.0),s,4)*0.5+0.5;
float worn=smoothstep(1.0-bQ.x*0.8,1.05-bQ.x*0.8,wn);
lum=0.5+bN(t,vec2(90.0),s+1.0)*0.03;wb=st;wc=worn*0.85;h=0.5-worn*0.2;
}else{
vec2 g=vec2(t.x,1.0-t.y)*vec2(bP.y,bP.x);
float ink=bGlyph(g,bS.w,bQ.x);
lum=0.5+bN(t,vec2(40.0),s)*0.02;wb=ink;h=0.5+ink*0.03;
}
gl_FragColor=vec4(clamp(lum,0.0,1.0),clamp(wb,0.0,1.0),clamp(wc,0.0,1.0),clamp(h,0.0,1.0));
}
`;

const GLSL_NOISE = `
uniform float bSeed;
varying vec2 vT;
${GLSL_PERIODIC}
void main(){
float a=bF(vT,vec2(4.0),bSeed,5)*0.5+0.5;
float b=bF(vT,vec2(16.0),bSeed+50.0,4)*0.5+0.5;
float c=bF(vT,vec2(48.0),bSeed+90.0,3)*0.5+0.5;
float d=bN(vT,vec2(6.0,96.0),bSeed+130.0)*0.5+0.5;
gl_FragColor=vec4(a,b,c,d);
}
`;

const GLSL_COPY = `
uniform sampler2D bSrc;
uniform float bLod;
varying vec2 vT;
void main(){gl_FragColor=textureLod(bSrc,vT,bLod);}
`;

const GLSL_VERTEX_HEAD = `
#ifdef USE_INSTANCING
attribute vec4 lwI0;
attribute vec4 lwI1;
#else
uniform vec4 lwI0;
uniform vec4 lwI1;
#endif
varying vec3 lwLocal;
varying vec3 lwScale;
varying vec3 lwObjN;
varying vec3 lwWorld;
varying vec3 lwWorldN;
varying vec4 lwJ0;
varying vec4 lwJ1;
`;

const GLSL_VERTEX_TAIL = `
{
vec4 lwW4=vec4(transformed,1.0);
mat4 lwMM=modelMatrix;
#ifdef USE_INSTANCING
lwMM=modelMatrix*instanceMatrix;
#endif
lwW4=lwMM*lwW4;
lwWorld=lwW4.xyz;
mat3 lwM3=mat3(lwMM);
lwScale=vec3(length(lwM3[0]),length(lwM3[1]),length(lwM3[2]));
lwLocal=transformed;
lwObjN=objectNormal;
lwWorldN=normalize(lwM3*(objectNormal/(lwScale*lwScale)));
lwJ0=lwI0;
lwJ1=lwI1;
}
`;

const GLSL_FRAGMENT_HEAD = `
#define LW_GR ${(GUARD * CONE.red).toFixed(6)}
#define LW_GB ${(GUARD * CONE.blue).toFixed(6)}
precision highp sampler2DArray;
uniform sampler2DArray lwTex;
uniform sampler2D lwNoise;
uniform sampler2D lwSite;
uniform vec4 lwSiteR;
uniform vec4 lwFamV;
uniform vec3 lwA;
uniform vec3 lwA1;
uniform vec3 lwA2;
uniform vec3 lwB;
uniform vec3 lwC;
uniform vec4 lwR;
uniform vec4 lwMt;
uniform vec4 lwX;
uniform vec4 lwV;
uniform vec4 lwBox;
uniform vec3 lwBoxC;
uniform vec2 lwOff;
uniform vec4 lwE1;
uniform vec3 lwHaze;
uniform vec4 lwT;
uniform vec4 lwTk;
uniform vec4 lwOv;
uniform vec4 lwZl;
uniform vec4 lwZf;
uniform vec4 lwZs;
uniform vec3 lwZc;
uniform vec4 lwZd;
uniform vec4 lwZe;
uniform vec4 lwZr;
uniform vec4 lwZm;
uniform vec3 lwLane;
uniform vec4 lwSp[4];
varying vec3 lwLocal;
varying vec3 lwScale;
varying vec3 lwObjN;
varying vec3 lwWorld;
varying vec3 lwWorldN;
varying vec4 lwJ0;
varying vec4 lwJ1;
${GLSL_HASH}
float lwLine(float x,float w){float fw=max(fwidth(x),1e-5);float d=abs(fract(x+0.5)-0.5);return 1.0-smoothstep(w-fw,w+fw,d);}
vec3 lwPerturb(vec3 pos,vec3 n,vec2 dh,float face){
vec3 sx=dFdx(pos),sy=dFdy(pos);
vec3 r1=cross(sy,n),r2=cross(n,sx);
float det=dot(sx,r1)*face;
vec3 grad=sign(det)*(dh.x*r1+dh.y*r2);
return normalize(abs(det)*n-grad);
}
void lwFixtures(vec3 p,vec3 n,vec3 v,float rough,out vec3 diff,out vec3 spec){
diff=vec3(0.0);spec=vec3(0.0);
if(lwZf.z<=0.0)return;
vec2 o=vec2(lwZr.x,lwZr.z);
float sp=max(lwZf.x,0.5);
vec2 b=floor((p.xz-o)/sp-0.5);
float slot=floor(lwT.y/max(lwZs.w,1.0));
float ro=max(rough,0.2);
float sh=2.0/(ro*ro*ro*ro)-2.0;
float hh=lwZf.y*lwZf.y;
for(int y=0;y<2;y++)for(int x=0;x<2;x++){
vec2 id=b+vec2(float(x),float(y));
vec2 c=o+(id+0.5)*sp;
if(c.x<lwZr.x||c.x>lwZr.y||c.y<lwZr.z||c.y>lwZr.w)continue;
vec3 L=vec3(c.x,lwZf.y,c.y)-p;
float d2=dot(L,L);
vec3 l=L*inversesqrt(d2+1e-4);
float h=lwH(vec3(id,lwZs.x+slot*17.0)).x;
float lvl=h<lwZs.z?0.0:(h<lwZs.z+lwZs.y?(lwH(vec3(id,lwZs.x+lwT.y*3.0+5.0)).y<0.5?0.12:1.0):1.0);
float fall=lvl*2.0*hh/(hh+d2);
float nl=max(dot(n,l),0.0);
diff+=fall*nl;
if(lwE1.z>0.5){vec3 hv=normalize(l+v);spec+=fall*nl*pow(max(dot(n,hv),0.0),sh)*(sh+2.0)*0.075;}
}
diff*=lwZf.z*lwZc;spec*=lwZf.z*lwZc;
}
struct LwS{vec3 c;float r;float m;float h;vec3 e;};
LwS lwSurface(vec3 base){
float role=lwV.y;
bool isFloor=role>0.5&&role<1.5;
bool isWall=(role>1.5&&role<2.5)||role>5.5;
float period=lwTk.w;
float k=period>0.0?mod(lwTk.z+floor((lwTk.y+lwJ0.w*period)/period),${CYCLES}.0):0.0;
float seed=fract(lwJ0.x+${GOLDEN}*k);
float age=fract(lwTk.x+lwJ0.w);
float fade=lwOv.x>=0.0?lwOv.x:min(1.0,lwJ1.w*0.5+0.5*age);
float scuffs=lwOv.y>=0.0?lwOv.y:min(1.0,lwJ1.x*0.4+0.7*age);
float dirtGain=lwOv.z>=0.0?lwOv.z:lwJ0.z;
float edgeGain=lwOv.w>=0.0?lwOv.w:lwJ1.z;
vec3 P0=lwLocal*lwScale;
vec3 an=abs(normalize(lwObjN));
bool top=an.y>=max(an.x,an.z);
vec2 uv=top?P0.xz:(an.x>=an.z?P0.zy:P0.xy);
if(isFloor)uv=lwWorld.xz;
vec2 jit=isFloor?vec2(0.0):vec2(fract(seed*61.8),fract(seed*38.2));
vec4 S=texture(lwTex,vec3(uv/max(lwFamV.z,0.05)+lwOff+jit,lwFamV.y));
vec3 A=lwJ0.y<0.3333?lwA:(lwJ0.y<0.6667?lwA1:lwA2);
float al=dot(A,vec3(0.2126,0.7152,0.0722));
A=mix(A,vec3(al),fract(seed*3.7)*0.12)*(0.92+0.16*fract(seed*7.31));
float lum=dot(base,vec3(0.2126,0.7152,0.0722));
float shade=lwV.x>0.0?clamp(lum/lwV.x,0.4,1.6):1.0;
int fam=int(lwFamV.x+0.5);
float wb=S.g,wc=S.b,h=S.a;
float edge=0.0;
if(lwBox.w>0.5){vec3 d=max((lwBox.xyz-abs(lwLocal-lwBoxC))*lwScale,0.0);float a=min(d.x,min(d.y,d.z));float z=max(d.x,max(d.y,d.z));float mid=d.x+d.y+d.z-a-z;edge=1.0-smoothstep(0.004,0.035,mid);}
vec4 N1=texture(lwNoise,lwWorld.xz*0.11+lwWorld.y*0.07);
vec4 N2=texture(lwNoise,vec2(dot(lwWorld.xz,vec2(0.7071)),lwWorld.y)*0.6+0.31);
float ew=edge*edgeGain*lwX.w*smoothstep(0.35,0.7,N2.b);
if(fam==6&&lwX.x>0.5){vec3 Qn=(lwLocal-lwBoxC)/max(lwBox.xyz,vec3(1e-3));float tp=top?Qn.x:(an.x>=an.z?Qn.z:Qn.x);float tw=lwX.y/max(lwBox.x*lwScale.x,0.05);wb=max(wb,1.0-smoothstep(tw,tw+0.01,abs(tp-lwX.z)));}
if(fam==0)wb=max(wb,ew*1.4);
vec3 c=A*(S.r*2.0);
c=mix(c,lwB,wb);
c=mix(c,lwC,wc);
float r=lwR.x+lwR.y*(S.r-0.5)*2.0;
r=mix(r,lwR.z,wb);
r=mix(r,lwR.w,wc);
float m=mix(mix(lwMt.x,lwMt.y,wb),lwMt.z,wc);
vec3 e=vec3(0.0);
if(fam==11)e=A*lwX.x*S.r*2.0;
if(fam!=0&&fam!=11&&fam!=13){c=mix(c,c*0.65+vec3(0.16),ew);r=mix(r,r*0.7+0.25,ew);h-=ew*0.1;}
c=mix(c*shade,base,lwFamV.w);
vec3 wn=normalize(lwWorldN);
float up=smoothstep(0.55,0.95,wn.y);
float fd=fade*0.55;
float l=dot(c,vec3(0.2126,0.7152,0.0722));
c=mix(c,vec3(l)*1.06+0.03,fd);
r=mix(r,max(r,0.72),fd*0.5);
float nearF=1.0-smoothstep(0.0,0.35,lwWorld.y);
float dirt=clamp(lwZd.y*dirtGain*(nearF*1.1+(isFloor?0.35:0.0))*smoothstep(0.35,0.8,N1.g*0.7+N1.r*0.5),0.0,1.0);
c=mix(c,vec3(0.11,0.095,0.08),dirt*0.6);r=mix(r,0.92,dirt*0.5);
float vert=1.0-abs(wn.y);
float band=1.0-smoothstep(isWall?0.3:0.12,isWall?0.55:0.3,lwWorld.y);
float kick=smoothstep(0.62,0.9,N2.a)*(0.5+0.5*N2.g);
float scuff=scuffs*vert*band*(isWall?0.55+kick:kick)*0.8;
c=mix(c,c*0.55,clamp(scuff,0.0,0.7));r=mix(r,0.55,scuff*0.5);
vec4 M=texture(lwSite,(lwWorld.xz-lwSiteR.xy)*lwSiteR.zw);
float dustAcc=isFloor?M.g:0.0;
float dust=clamp(lwZd.x*(isFloor?0.12*smoothstep(0.45,0.8,N1.b)+dustAcc*smoothstep(0.2,0.6,N1.b+0.25)*1.5:(up*0.8+0.12)*smoothstep(0.3,0.75,N1.b)),0.0,1.0);
float debris=isFloor?step(0.8,N1.b)*smoothstep(0.25,0.6,dustAcc)*lwZd.x:0.0;
c=mix(c,vec3(0.36,0.34,0.31),dust*0.6);r=mix(r,0.95,dust*0.7);m=mix(m,0.0,dust*0.6);
c=mix(c,vec3(0.2,0.18,0.15),debris*0.6);
float wet=lwZd.z*lwJ1.y*(isFloor?0.3+0.7*smoothstep(0.3,0.7,N1.r):(0.15+0.6*nearF));
if(isFloor){
vec2 X=lwWorld.xz;
if(lwX.x>0.5){vec2 g=X/lwX.x;float jt=max(lwLine(g.x,0.004/lwX.x),lwLine(g.y,0.004/lwX.x));vec3 ph=lwH(vec3(floor(g),11.0));
vec2 pf=fract(g);vec2 lo=0.15+ph.xy*0.4;vec2 hi=lo+0.15+ph.z*0.3;
float patchArea=step(ph.z,lwX.y)*step(lo.x,pf.x)*step(pf.x,hi.x)*step(lo.y,pf.y)*step(pf.y,hi.y);
c*=1.0-jt*0.45;h-=jt*0.4;c=mix(c,c*(0.85+0.3*ph.x),patchArea);r=mix(r,r*0.9+0.08,patchArea);}
float tyre=clamp(M.r*lwZe.y*1.6,0.0,1.0);
c=mix(c,c*0.28,tyre*0.75);r=mix(r,0.55,tyre*0.4);
vec2 zmin=vec2(lwZr.x,lwZr.z),zsize=vec2(lwZr.y-lwZr.x,lwZr.w-lwZr.z);
vec2 rel=X-zmin;
float mark=0.0;
float dx=min(rel.x,zsize.x-rel.x),dz=min(rel.y,zsize.y-rel.y);
float fwx=max(fwidth(X.x),1e-4);
float de=min(dx,dz);
if(lwZm.x>0.5&&lwZm.x<1.5)mark=1.0-smoothstep(0.05,0.05+fwx,abs(de-0.22));
if(lwZm.x>2.5&&lwZm.x<3.5)mark=max(1.0-smoothstep(0.05,0.05+fwx,abs(de-0.12)),step(de,1.2)*step(0.3,de)*step(0.5,fract((X.x+X.y)/0.7)));
if(lwZm.x>3.5&&lwZm.x<4.5){bool alongX=zsize.x>=zsize.y;float a=alongX?rel.y-zsize.y*0.5:rel.x-zsize.x*0.5;float b=alongX?X.x:X.y;mark=(1.0-smoothstep(0.05,0.05+fwx,abs(a)))*step(0.5,fract(b/1.2));}
if(lwZm.x>4.5)mark=lwLine(rel.x/2.7,0.05/2.7)*step(0.5,dz)*step(dz,5.5);
float laneWear=clamp(M.b*lwZe.z*1.6,0.0,1.0)*smoothstep(0.25,0.75,N1.b);
float paint=mark*(1.0-laneWear);
c=mix(c,lwLane*(0.9+0.15*N1.g),paint*0.92);r=mix(r,0.5,paint);h+=paint*0.05;
float pud=smoothstep(1.0-lwZe.x*0.85,1.12-lwZe.x*0.85,M.a+N1.g*0.12)*step(0.01,lwZe.x);
float spl=0.0,oil=0.0;
for(int si=0;si<4;si++){vec4 Sp=lwSp[si];if(Sp.w<=0.0)continue;vec2 cc=zmin+Sp.xy*zsize;float d=length(X-cc)/max(Sp.z,0.05)+(N1.b-0.5)*0.35;float a=(1.0-smoothstep(0.75,1.0,d))*Sp.w;if(si<2)oil=max(oil,a);else spl=max(spl,a);}
wet=max(wet,max(pud,spl));
c=mix(c,c*vec3(0.32,0.3,0.28),oil*0.7);r=mix(r,0.12,oil);wet=max(wet,oil*0.6);
h*=1.0-max(pud,oil);
}
c*=1.0-0.42*wet;r=mix(r,0.06,wet*0.9);
LwS s;
s.c=max(c,vec3(0.0));s.r=clamp(r,0.04,1.0);s.m=clamp(m,0.0,1.0);s.h=h;s.e=e;
return s;
}
`;

const GLSL_COLOR = `
LwS lwSf=lwSurface(diffuseColor.rgb);
diffuseColor.rgb=lwSf.c;
`;

const GLSL_NORMAL = `
if(lwE1.z>0.5&&lwMt.w>0.0){vec2 lwDh=vec2(dFdx(lwSf.h),dFdy(lwSf.h))*lwMt.w*lwE1.w;normal=lwPerturb(-vViewPosition,normal,lwDh,faceDirection);}
`;

const GLSL_LIGHT = `
{
vec3 lwFd,lwFs;
lwFixtures(lwWorld,normalize(lwWorldN),normalize(cameraPosition-lwWorld),material.roughness,lwFd,lwFs);
outgoingLight=(outgoingLight-totalEmissiveRadiance)*lwZl.rgb*lwZl.w+totalEmissiveRadiance+lwFd*material.diffuseColor+lwFs*material.specularColor;
}
`;

const GLSL_OUTPUT = `
{
float lwDist=length(vViewPosition);
float lwHz=1.0-exp(-lwE1.x*lwDist*(0.55+0.45*exp(-max(lwWorld.y,0.0)*lwE1.y)));
gl_FragColor.rgb=mix(gl_FragColor.rgb,lwHaze,clamp(lwHz,0.0,0.9));
gl_FragColor.rgb=max(gl_FragColor.rgb,vec3(0.0));
gl_FragColor.g=max(gl_FragColor.g,min(gl_FragColor.r*LW_GR,gl_FragColor.b*LW_GB));
}
`;

function inject(source, anchor, text, after = true) {
  if (!source.includes(anchor)) throw new Error("Living world shader anchor missing: " + anchor);
  return source.replace(anchor, after ? anchor + "\n" + text : text + "\n" + anchor);
}

function patchShader(shader) {
  Object.assign(shader.uniforms, this.userData.lw);
  let v = shader.vertexShader;
  v = inject(v, "#include <common>", GLSL_VERTEX_HEAD);
  v = inject(v, "#include <project_vertex>", GLSL_VERTEX_TAIL);
  shader.vertexShader = v;
  let f = shader.fragmentShader;
  f = inject(f, "#include <common>", GLSL_FRAGMENT_HEAD);
  f = inject(f, "#include <color_fragment>", GLSL_COLOR);
  f = inject(f, "#include <roughnessmap_fragment>", "roughnessFactor=lwSf.r;");
  f = inject(f, "#include <metalnessmap_fragment>", "metalnessFactor=lwSf.m;");
  f = inject(f, "#include <normal_fragment_maps>", GLSL_NORMAL);
  f = inject(f, "#include <emissivemap_fragment>", "totalEmissiveRadiance+=lwSf.e;");
  f = inject(f, "#include <opaque_fragment>", GLSL_LIGHT, false);
  f = inject(f, "#include <opaque_fragment>", GLSL_OUTPUT);
  shader.fragmentShader = f;
}

function programKey() {
  return VERSION;
}

export function siteMaskPlan(site) {
  const [x0, x1, z0, z1] = site.extent;
  const width = x1 - x0, depth = z1 - z0;
  const scale = Math.min(BAKE.siteTexels / Math.max(width, depth), 24);
  return {x0, z0, width, depth, scale, w: Math.max(4, Math.ceil(width * scale)), h: Math.max(4, Math.ceil(depth * scale))};
}

function drawSiteMask(site, seed, makeCanvas) {
  const plan = siteMaskPlan(site);
  const {x0, z0, scale, w, h} = plan;
  const canvas = makeCanvas(w, h);
  const ctx = canvas.getContext("2d", {willReadFrequently: true});
  const out = new Uint8Array(w * h * 4);
  const px = x => (x - x0) * scale, pz = z => (z - z0) * scale;
  const pts = site.waypoints ?? [];
  const edges = (site.edges ?? []).filter(e => pts[e[0]] && pts[e[1]]);
  const r = rng(hash(seed, "site-mask"));
  const weightOf = edges.map((e, i) => 0.25 + 0.75 * unit(hash(seed, e[0], e[1], i, "traffic")) ** 0.7);
  const [ex0, ex1, ez0, ez1] = site.extent;
  const channel = (index, draw, blur) => {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.filter = "none";
    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
    draw();
    if (blur > 0.3) {
      ctx.save();
      ctx.filter = `blur(${blur.toFixed(2)}px)`;
      ctx.globalCompositeOperation = "copy";
      ctx.drawImage(canvas, 0, 0);
      ctx.restore();
    }
    const data = ctx.getImageData(0, 0, w, h).data;
    for (let k = 0; k < w * h; k++) out[k * 4 + index] = data[k * 4];
  };
  const pair = (ax, az, bx, bz, offset, width, alpha) => {
    const dx = bx - ax, dz = bz - az, len = Math.hypot(dx, dz) || 1, nx = -dz / len, nz = dx / len;
    ctx.strokeStyle = `rgba(255,255,255,${alpha.toFixed(3)})`;
    ctx.lineWidth = Math.max(1, width * scale);
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(px(ax + nx * offset * side), pz(az + nz * offset * side));
      ctx.lineTo(px(bx + nx * offset * side), pz(bz + nz * offset * side));
      ctx.stroke();
    }
  };
  const neighbours = pts.map(() => []);
  edges.forEach(([a, b]) => { neighbours[a].push(b); neighbours[b].push(a); });
  channel(0, () => {
    ctx.lineCap = "round";
    edges.forEach(([a, b], i) => {
      const passes = 1 + Math.floor(weightOf[i] * 3);
      for (let p = 0; p < passes; p++) {
        const j = (r() - 0.5) * 0.25, off = 0.42 + (r() - 0.5) * 0.08;
        pair(pts[a][0] + j, pts[a][1] + j, pts[b][0] + j, pts[b][1] + j, off, 0.12, 0.32 * weightOf[i]);
      }
    });
    pts.forEach((node, n) => {
      const list = neighbours[n];
      for (let p = 0; p + 1 < list.length && p < 3; p++) {
        if (r() > 0.6) continue;
        const A = pts[list[p]], B = pts[list[(p + 1) % list.length]];
        const da = Math.hypot(A[0] - node[0], A[1] - node[1]) || 1, db = Math.hypot(B[0] - node[0], B[1] - node[1]) || 1;
        const ra = Math.min(1.6, da / 2), rb = Math.min(1.6, db / 2);
        const sa = [node[0] + (A[0] - node[0]) / da * ra, node[1] + (A[1] - node[1]) / da * ra];
        const sb = [node[0] + (B[0] - node[0]) / db * rb, node[1] + (B[1] - node[1]) / db * rb];
        ctx.strokeStyle = "rgba(255,255,255,0.3)";
        ctx.lineWidth = Math.max(1, 0.12 * scale);
        for (const off of [-0.42, 0.42]) {
          ctx.beginPath();
          ctx.moveTo(px(sa[0] + off * 0.7), pz(sa[1] + off * 0.7));
          ctx.quadraticCurveTo(px(node[0] + off), pz(node[1] + off), px(sb[0] + off * 0.7), pz(sb[1] + off * 0.7));
          ctx.stroke();
        }
      }
    });
  }, scale * 0.03);
  channel(1, () => {
    ctx.fillStyle = "#fff";
    for (const [x, z, bw, bd] of site.boxes) ctx.fillRect(px(x - bw / 2), pz(z - bd / 2), Math.max(1, bw * scale), Math.max(1, bd * scale));
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = scale * 0.5;
    ctx.strokeRect(px(ex0), pz(ez0), (ex1 - ex0) * scale, (ez1 - ez0) * scale);
  }, scale * 0.45);
  channel(2, () => {
    ctx.lineCap = "round";
    edges.forEach(([a, b], i) => {
      ctx.strokeStyle = `rgba(255,255,255,${(0.35 * weightOf[i]).toFixed(3)})`;
      ctx.lineWidth = 1.5 * scale;
      ctx.beginPath();
      ctx.moveTo(px(pts[a][0]), pz(pts[a][1]));
      ctx.lineTo(px(pts[b][0]), pz(pts[b][1]));
      ctx.stroke();
    });
  }, scale * 0.35);
  channel(3, () => {
    const zones = site.zones ?? [];
    const wetWeight = z => ({yard: 3, loading: 2.5, loading_bay: 3, staging: 1.5, workshop: 1.2, office: 0.2})[zoneKind(z.kind)] ?? 1;
    const count = Math.round((ex1 - ex0) * (ez1 - ez0) / 22);
    ctx.globalCompositeOperation = "lighter";
    for (let k = 0; k < count; k++) {
      let x = ex0 + r() * (ex1 - ex0), z = ez0 + r() * (ez1 - ez0);
      const zone = zones.length ? zones[Math.floor(r() * zones.length)] : null;
      if (zone && r() < Math.min(0.85, wetWeight(zone) / 3)) { x = zone.rect[0] + r() * (zone.rect[1] - zone.rect[0]); z = zone.rect[2] + r() * (zone.rect[3] - zone.rect[2]); }
      const rad = (0.5 + r() * 2.2) * scale, depth = 0.35 + 0.65 * r(), turn = r() * Math.PI, stretch = 1 + r() * 1.5;
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, rad);
      g.addColorStop(0, `rgba(255,255,255,${depth.toFixed(3)})`);
      g.addColorStop(1, "rgba(255,255,255,0)");
      ctx.save();
      ctx.translate(px(x), pz(z));
      ctx.rotate(turn);
      ctx.scale(stretch, 1);
      ctx.fillStyle = g;
      ctx.fillRect(-rad, -rad, rad * 2, rad * 2);
      ctx.restore();
    }
    ctx.globalCompositeOperation = "source-over";
  }, scale * 0.12);
  return {plan, data: out};
}

export function createLivingWorld(T, options) {
  const {renderer, sun, hemi} = options;
  const marker = options.marker ?? null;
  let mode = MODES.includes(options.mode) ? options.mode : "plain";
  let rangeChoice = options.range ?? null;
  let base = (options.seed ?? 1) >>> 0, layout = "", seed = hash(base, layout);
  let tick = Math.max(0, Math.floor(options.tick ?? 0)), speed = options.speed ?? 1, quality = options.quality in QUALITY ? options.quality : "medium";
  let overrides = null, paused = false, current = null, zoneStates = [], timer = 0, last = null, acc = 0, place = null;
  let clock = 0, batch = 0, bakes = 0, siteMaskInfo = null;
  const plainLights = {sunColor: sun.color.clone(), sunIntensity: sun.intensity, sunPosition: sun.position.clone(), hemiColor: hemi.color.clone(), hemiGround: hemi.groundColor.clone(), hemiIntensity: hemi.intensity, shadow: sun.shadow.mapSize.x, camera: {left: sun.shadow.camera.left, right: sun.shadow.camera.right, top: sun.shadow.camera.top, bottom: sun.shadow.camera.bottom, near: sun.shadow.camera.near, far: sun.shadow.camera.far}};
  const focusPoint = new T.Vector3();
  const sunDir = new T.Vector3(0, 1, 0);
  const bakeTarget = new T.WebGLArrayRenderTarget(BAKE.size, BAKE.size, BAKE.layers, {depthBuffer: false});
  const arrayTexture = bakeTarget.texture;
  arrayTexture.minFilter = T.LinearMipmapLinearFilter;
  arrayTexture.magFilter = T.LinearFilter;
  arrayTexture.wrapS = arrayTexture.wrapT = T.RepeatWrapping;
  arrayTexture.generateMipmaps = false;
  arrayTexture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  arrayTexture.mipmaps = Array.from({length: BAKE.levels}, () => ({}));
  const scratch = new T.WebGLRenderTarget(BAKE.size, BAKE.size, {depthBuffer: false, generateMipmaps: true, minFilter: T.LinearMipmapLinearFilter, magFilter: T.LinearFilter, wrapS: T.RepeatWrapping, wrapT: T.RepeatWrapping});
  const noiseTarget = new T.WebGLRenderTarget(BAKE.noise, BAKE.noise, {depthBuffer: false, generateMipmaps: true, minFilter: T.LinearMipmapLinearFilter, magFilter: T.LinearFilter, wrapS: T.RepeatWrapping, wrapT: T.RepeatWrapping});
  const bakeVertex = "varying vec2 vT;void main(){vT=position.xy*0.5+0.5;gl_Position=vec4(position.xy,0.0,1.0);}";
  const bakeMaterial = new T.ShaderMaterial({vertexShader: bakeVertex, fragmentShader: GLSL_BAKE, uniforms: {bP: {value: new T.Vector4()}, bQ: {value: new T.Vector4()}, bS: {value: new T.Vector4()}, bFam: {value: 0}}, depthTest: false, depthWrite: false});
  const noiseMaterial = new T.ShaderMaterial({vertexShader: bakeVertex, fragmentShader: GLSL_NOISE, uniforms: {bSeed: {value: 7}}, depthTest: false, depthWrite: false});
  const copyMaterial = new T.ShaderMaterial({vertexShader: bakeVertex, fragmentShader: GLSL_COPY, uniforms: {bSrc: {value: scratch.texture}, bLod: {value: 0}}, depthTest: false, depthWrite: false});
  const bakeQuad = new T.Mesh(new T.PlaneGeometry(2, 2), bakeMaterial);
  bakeQuad.frustumCulled = false;
  const bakeScene = new T.Scene();
  bakeScene.add(bakeQuad);
  const bakeCamera = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const blankSite = new T.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
  blankSite.needsUpdate = true;
  const shared = {
    lwTex: {value: arrayTexture}, lwNoise: {value: noiseTarget.texture}, lwSite: {value: blankSite}, lwSiteR: {value: new T.Vector4(0, 0, 1, 1)},
    lwE1: {value: new T.Vector4(0, 0.35, QUALITY[quality].level, 0.0025)}, lwHaze: {value: new T.Vector3()}, lwT: {value: new T.Vector4()}, lwTk: {value: new T.Vector4()}, lwOv: {value: new T.Vector4(-1, -1, -1, -1)},
  };
  const bindings = [];
  const pool = new Map();
  const recipeCache = new Map();
  const layers = new Map();
  const freeLayers = Array.from({length: BAKE.layers - 1}, (_, i) => BAKE.layers - 1 - i);
  const queue = [];

  function withRenderer(fn) {
    const target = renderer.getRenderTarget(), shadow = renderer.shadowMap.needsUpdate, clear = renderer.autoClear;
    const layer = renderer.getActiveCubeFace(), mip = renderer.getActiveMipmapLevel();
    renderer.shadowMap.needsUpdate = false;
    try {
      fn();
    } finally {
      renderer.autoClear = clear;
      renderer.setRenderTarget(target, layer, mip);
      renderer.shadowMap.needsUpdate = shadow;
    }
  }

  withRenderer(() => {
    renderer.initRenderTarget(bakeTarget);
    bakeQuad.material = noiseMaterial;
    renderer.setRenderTarget(noiseTarget);
    renderer.render(bakeScene, bakeCamera);
    bakeMaterial.uniforms.bFam.value = -5;
    bakeLayer(0);
  });

  function zoneUniforms(rect) {
    return {lwZl: {value: new T.Vector4(1, 1, 1, 1)}, lwZf: {value: new T.Vector4(4, 3, 0, 0)}, lwZs: {value: new T.Vector4(0, 0, 0, 160)}, lwZc: {value: new T.Vector3(1, 1, 1)}, lwZd: {value: new T.Vector4()}, lwZe: {value: new T.Vector4()}, lwZr: {value: new T.Vector4(rect[0], rect[1], rect[2], rect[3])}, lwZm: {value: new T.Vector4()}, lwLane: {value: new T.Vector3(0.8, 0.6, 0.05)}, lwSp: {value: [0, 1, 2, 3].map(() => new T.Vector4())}};
  }
  let zones = [{name: "Site", kind: "room", group: "site:room", rect: [-5, 5, -4, 4], area: Infinity, uniforms: zoneUniforms([-5, 5, -4, 4])}];

  function makeCanvas(w, h) {
    if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    return c;
  }

  function setSite(site) {
    const extent = site.extent ?? [-5, 5, -4, 4];
    const list = Array.isArray(site.zones) && site.zones.length ? site.zones : [{name: "Site", kind: "room", rect: extent}];
    const seen = new Map();
    zones = list.map(z => {
      const kind = zoneKind(z.kind), rank = seen.get(kind) ?? 0;
      seen.set(kind, rank + 1);
      return {name: z.name ?? "Zone", kind, group: kind + ":" + (rank % SKIN_GROUPS), rect: z.rect, area: (z.rect[1] - z.rect[0]) * (z.rect[3] - z.rect[2]), uniforms: zoneUniforms(z.rect)};
    });
    const siteKind = zones.length === 1 ? zones[0].kind : "corridor";
    zones.push({name: "Site", kind: siteKind, group: "site:" + siteKind, rect: extent, area: Infinity, uniforms: zoneUniforms(extent)});
    for (const binding of bindings.splice(0)) restoreBinding(binding);
    for (const material of pool.values()) material.dispose();
    pool.clear();
    const mask = drawSiteMask(site, hash(site.seed ?? 0, site.kind ?? "", "mask"), makeCanvas);
    const texture = new T.DataTexture(mask.data, mask.plan.w, mask.plan.h);
    texture.generateMipmaps = true;
    texture.minFilter = T.LinearMipmapLinearFilter;
    texture.magFilter = T.LinearFilter;
    texture.needsUpdate = true;
    if (shared.lwSite.value !== blankSite) shared.lwSite.value.dispose();
    shared.lwSite.value = texture;
    shared.lwSiteR.value.set(mask.plan.x0, mask.plan.z0, 1 / mask.plan.width, 1 / mask.plan.depth);
    siteMaskInfo = {w: mask.plan.w, h: mask.plan.h, metresPerTexel: 1 / mask.plan.scale};
    return zones.length - 1;
  }

  function zoneAt(x, z) {
    let best = zones.length - 1, area = Infinity;
    for (let i = 0; i < zones.length - 1; i++) {
      const [x0, x1, z0, z1] = zones[i].rect;
      if (x >= x0 && x <= x1 && z >= z0 && z <= z1 && zones[i].area < area) { best = i; area = zones[i].area; }
    }
    return best;
  }

  function livingMaterial(zone, part, plain, instanced) {
    const vertexColors = Boolean(plain.vertexColors);
    const transparent = Boolean(plain.transparent) && part.role !== "sign";
    const bounds = part.bounds ? part.bounds.flat().map(v => v.toFixed(3)).join(",") : "";
    const key = [zone, part.key, bounds, instanced ? 1 : 0, vertexColors ? 1 : 0, transparent ? 1 : 0, plain.side ?? 0, part.level ?? 0].join("|");
    if (pool.has(key)) return pool.get(key);
    const colour = plain.color ? plain.color.clone() : new T.Color(1, 1, 1);
    const material = new T.MeshStandardMaterial({color: vertexColors ? new T.Color(1, 1, 1) : colour, vertexColors, transparent, opacity: transparent ? plain.opacity ?? 1 : 1, side: plain.side ?? T.FrontSide, depthWrite: transparent ? plain.depthWrite ?? true : true, roughness: 0.6, metalness: 0});
    if (part.level) { material.polygonOffset = true; material.polygonOffsetFactor = -part.level; material.polygonOffsetUnits = -2 * part.level; }
    const ref = vertexColors ? Math.max(plain.userData?.lumRef ?? 0.3, 0.02) : 0;
    material.userData.lw = {lwFamV: {value: new T.Vector4()}, lwA: {value: new T.Vector3()}, lwA1: {value: new T.Vector3()}, lwA2: {value: new T.Vector3()}, lwB: {value: new T.Vector3()}, lwC: {value: new T.Vector3()}, lwR: {value: new T.Vector4()}, lwMt: {value: new T.Vector4()}, lwX: {value: new T.Vector4()}, lwV: {value: new T.Vector4(ref, ROLES[part.role] ?? 0, 0, 0)}, lwBox: {value: new T.Vector4(0.5, 0.5, 0.5, part.box === false ? 0 : 1)}, lwBoxC: {value: new T.Vector3()}, lwOff: {value: new T.Vector2()}, lwI0: {value: new T.Vector4(0.37, 0.1, 1, 0.5)}, lwI1: {value: new T.Vector4(0.3, 1, 0.6, 0.3)}, ...shared, ...zones[zone].uniforms};
    if (part.bounds) {
      const [lo, hi] = part.bounds;
      material.userData.lw.lwBox.value.set((hi[0] - lo[0]) / 2, (hi[1] - lo[1]) / 2, (hi[2] - lo[2]) / 2, 1);
      material.userData.lw.lwBoxC.value.set((hi[0] + lo[0]) / 2, (hi[1] + lo[1]) / 2, (hi[2] + lo[2]) / 2);
    }
    material.userData.part = part;
    material.userData.zone = zone;
    material.userData.recipe = null;
    material.userData.layer = -1;
    material.onBeforeCompile = patchShader;
    material.customProgramCacheKey = programKey;
    pool.set(key, material);
    return material;
  }

  function bind(object, zone, parts, ids = null) {
    const plain = object.material;
    const list = Array.isArray(plain) ? plain : [plain];
    if (object === marker || list.some(m => !m || (!m.isMeshStandardMaterial && !m.isMeshBasicMaterial))) return null;
    const instanced = Boolean(object.isInstancedMesh);
    const living = list.map((m, i) => livingMaterial(zone, parts[Math.min(i, parts.length - 1)], m, instanced));
    const binding = {object, zone, plain, living: Array.isArray(plain) ? living : living[0], ids, attributes: null, traits: ""};
    if (instanced && ids) {
      const count = ids.length;
      const a0 = new T.InstancedBufferAttribute(new Float32Array(count * 4), 4);
      const a1 = new T.InstancedBufferAttribute(new Float32Array(count * 4), 4);
      object.geometry.setAttribute("lwI0", a0);
      object.geometry.setAttribute("lwI1", a1);
      binding.attributes = [a0, a1];
    }
    bindings.push(binding);
    if (current && !current.plain) { object.material = binding.living; updateBinding(binding); }
    return binding;
  }

  function restoreBinding(binding) {
    binding.object.material = binding.plain;
  }

  function release(object) {
    const i = bindings.findIndex(b => b.object === object);
    if (i >= 0) { restoreBinding(bindings[i]); bindings.splice(i, 1); }
  }

  function range() {
    return rangeOf(mode, rangeChoice);
  }

  function recipeFor(zone, part) {
    const skin = zoneSkin(seed, tick, mode, zones[zone].group, part.key);
    const glyph = part.role === "sign" ? (current.sign.glyph + (part.glyph ?? 0)) % 9973 : null;
    const r = range();
    const kind = zones[zone].kind;
    const key = [skin, part.family ?? "", part.familyRole ?? part.role ?? "", r, glyph ?? "", part.role === "floor" ? kind : ""].join("|");
    let recipe = recipeCache.get(key);
    if (!recipe) {
      recipe = mint(skin, {family: part.family, role: part.familyRole ?? part.role, range: r, zone: kind, glyph});
      recipeCache.set(key, recipe);
      if (recipeCache.size > 4096) recipeCache.delete(recipeCache.keys().next().value);
    }
    return recipe;
  }

  function layerFor(recipe) {
    const entry = layers.get(recipe.key);
    if (entry) { entry.used = clock; return entry.layer; }
    if (!queue.some(q => q.key === recipe.key)) queue.push(recipe);
    return -1;
  }

  function evict() {
    const live = new Set();
    for (const material of pool.values()) if (material.userData.recipe) live.add(material.userData.recipe.key);
    let victim = null;
    for (const [key, entry] of layers) if (!live.has(key) && entry.batch !== batch && (!victim || entry.used < victim[1].used)) victim = [key, entry];
    if (!victim) return false;
    layers.delete(victim[0]);
    freeLayers.push(victim[1].layer);
    return true;
  }

  function bakeOne(recipe) {
    if (layers.has(recipe.key)) return true;
    if (!freeLayers.length && !evict()) return false;
    const layer = freeLayers.pop();
    const u = bakeMaterial.uniforms;
    u.bP.value.fromArray(recipe.bake.p);
    u.bQ.value.fromArray(recipe.bake.q);
    u.bS.value.set(recipe.seed % 9973, recipe.tile, recipe.family === "label" ? 0 : recipe.bake.v, recipe.family === "label" ? recipe.bake.v : 0);
    u.bFam.value = FAMILIES.indexOf(recipe.family);
    bakeLayer(layer);
    layers.set(recipe.key, {layer, used: clock, batch});
    return true;
  }

  function bakeLayer(layer) {
    bakeQuad.material = bakeMaterial;
    renderer.setRenderTarget(scratch);
    renderer.render(bakeScene, bakeCamera);
    bakeQuad.material = copyMaterial;
    for (let level = 0; level < BAKE.levels; level++) {
      const size = Math.max(1, BAKE.size >> level);
      copyMaterial.uniforms.bLod.value = level;
      bakeTarget.viewport.set(0, 0, size, size);
      renderer.setRenderTarget(bakeTarget, layer, level);
      renderer.render(bakeScene, bakeCamera);
    }
    bakeTarget.viewport.set(0, 0, BAKE.size, BAKE.size);
    bakeQuad.material = bakeMaterial;
  }

  function flush(limit = Infinity) {
    if (!queue.length) return 0;
    let done = 0;
    batch++;
    withRenderer(() => {
      while (queue.length && done < limit) {
        const recipe = queue[0];
        if (!bakeOne(recipe)) break;
        queue.shift();
        done++;
      }
    });
    bakes += done;
    if (done && current && !current.plain) for (const binding of bindings) updateRecipes(binding);
    return done;
  }

  function setRecipe(material, recipe, layer) {
    if (material.userData.recipe === recipe && material.userData.layer === layer) return;
    const u = material.userData.lw;
    u.lwFamV.value.set(FAMILIES.indexOf(recipe.family), layer, recipe.tile, recipe.keep);
    u.lwA.value.fromArray(recipe.colors[0]);
    u.lwA1.value.fromArray(recipe.colors[1]);
    u.lwA2.value.fromArray(recipe.colors[2]);
    u.lwB.value.fromArray(recipe.colors[3]);
    u.lwC.value.fromArray(recipe.colors[4]);
    u.lwR.value.fromArray(recipe.r);
    u.lwMt.value.fromArray(recipe.m);
    u.lwX.value.set(recipe.x[0], recipe.x[1], recipe.x[2], recipe.edge);
    u.lwOff.value.fromArray(recipe.offset);
    material.userData.recipe = recipe;
    material.userData.layer = layer;
  }

  function updateRecipes(binding) {
    const materials = Array.isArray(binding.living) ? binding.living : [binding.living];
    for (const material of materials) {
      const recipe = recipeFor(binding.zone, material.userData.part);
      const layer = layerFor(recipe);
      setRecipe(material, recipe, Math.max(0, layer));
    }
  }

  function updateTraits(binding, key) {
    if (!binding.attributes || binding.traits === key) return;
    binding.traits = key;
    const [a0, a1] = binding.attributes;
    for (let i = 0; i < binding.ids.length; i++) {
      const a = instanceTraits(seed, tick, mode, binding.ids[i]);
      a0.setXYZW(i, a.seed, a.slot, a.dirt, a.phase);
      a1.setXYZW(i, a.scuff, a.wet, a.edge, a.fade);
    }
    a0.needsUpdate = true;
    a1.needsUpdate = true;
  }

  function updateBinding(binding) {
    updateRecipes(binding);
    const S = scales(mode);
    updateTraits(binding, [seed, mode, S.episode ? Math.floor(tick / S.episode) : 0].join(":"));
  }

  function applyLights(L) {
    sun.color.setRGB(...L.sun.color);
    sun.intensity = L.sun.intensity;
    sunDir.set(...L.sun.dir).normalize();
    sun.position.copy(focusPoint).addScaledVector(sunDir, 30);
    sun.target.position.copy(focusPoint);
    sun.target.updateMatrixWorld();
    hemi.color.setRGB(...L.hemi.sky);
    hemi.groundColor.setRGB(...L.hemi.groundColor);
    hemi.intensity = L.hemi.intensity;
    shared.lwE1.value.x = L.haze.density;
    shared.lwE1.value.y = L.haze.falloff;
    shared.lwHaze.value.fromArray(L.haze.color);
    shared.lwT.value.set(tick / TICK_HZ, tick % 1048576, L.daylight, 0);
    const u = timeUniforms(tick, mode);
    shared.lwTk.value.set(u.wear, u.tickMod, u.cycle, u.period);
    const o = overrides ?? {};
    shared.lwOv.value.set(o.fade ?? -1, o.scuffs ?? -1, o.dirt ?? -1, o.edge ?? -1);
    configureShadow(false);
  }

  function applyZoneState(index) {
    const zone = zones[index];
    const Z = zoneLook(seed, tick, mode, index, zone.kind, overrides, range());
    const u = zone.uniforms;
    u.lwZl.value.set(...Z.grade.tint, Z.grade.level);
    u.lwZf.value.set(Z.fixtures.spacing, Z.fixtures.height, Z.fixtures.intensity * (1 - 0.6 * current.daylight), 0);
    u.lwZs.value.set(Z.seed, Z.fixtures.flicker, Z.fixtures.off, Z.fixtures.period);
    u.lwZc.value.fromArray(Z.fixtures.color);
    u.lwZd.value.set(Z.env.dust, Z.env.dirt, Z.env.wet, 0);
    u.lwZe.value.set(Z.floor.puddles, Z.floor.tyres, Z.floor.lane, Z.seed % 997);
    u.lwZm.value.set(Z.floor.marking, Z.floor.spacing, 0, 0);
    u.lwLane.value.fromArray(Z.laneColor);
    Z.floor.spills.forEach((s, i) => u.lwSp.value[i].set(s.u, s.v, s.radius, s.amount));
    return Z;
  }

  function configureShadow(plain) {
    const camera = sun.shadow.camera;
    if (plain && zones.length <= 2 && zones[0].kind === "room") {
      Object.assign(camera, plainLights.camera);
      sun.position.copy(plainLights.sunPosition);
      sun.target.position.set(0, 0, 0);
    } else {
      const half = QUALITY[quality].window / 2, size = plain ? plainLights.shadow : QUALITY[quality].shadow;
      const texel = (2 * half) / size;
      const fx = Math.round(focusPoint.x / texel) * texel, fz = Math.round(focusPoint.z / texel) * texel;
      const dir = plain ? plainLights.sunPosition.clone().normalize() : sunDir.clone();
      sun.target.position.set(fx, 0, fz);
      sun.position.set(fx, 0, fz).add(dir.multiplyScalar(30));
      Object.assign(camera, {left: -half, right: half, top: half, bottom: -half, near: 1, far: 70});
    }
    sun.target.updateMatrixWorld();
    camera.updateProjectionMatrix();
    const size = plain ? plainLights.shadow : QUALITY[quality].shadow;
    if (sun.shadow.mapSize.x !== size) {
      sun.shadow.mapSize.set(size, size);
      if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
    }
    renderer.shadowMap.needsUpdate = true;
  }

  function applyPlainLights() {
    sun.color.copy(plainLights.sunColor);
    sun.intensity = plainLights.sunIntensity;
    sun.position.copy(plainLights.sunPosition);
    hemi.color.copy(plainLights.hemiColor);
    hemi.groundColor.copy(plainLights.hemiGround);
    hemi.intensity = plainLights.hemiIntensity;
    configureShadow(true);
  }

  function refresh() {
    clock++;
    current = look(seed, tick, mode, overrides, range(), place);
    if (current.plain) {
      for (const binding of bindings) binding.object.material = binding.plain;
      applyPlainLights();
      zoneStates = [];
      return;
    }
    applyLights(current);
    zoneStates = zones.map((_, i) => applyZoneState(i));
    for (const binding of bindings) { binding.object.material = binding.living; updateBinding(binding); }
  }

  function withPlain(fn) {
    if (mode === "plain") return fn();
    for (const binding of bindings) binding.object.material = binding.plain;
    applyPlainLights();
    try {
      return fn();
    } finally {
      for (const binding of bindings) binding.object.material = binding.living;
      applyLights(current);
    }
  }

  function update(now) {
    const hidden = typeof document !== "undefined" && document.hidden;
    if (hidden || paused || mode === "plain") { last = null; acc = 0; return false; }
    if (last === null || now - last > 1000) { last = now; return false; }
    acc += now - last;
    last = now;
    const step = 1000 / TICK_HZ;
    if (acc < step) return false;
    const steps = Math.min(4, Math.floor(acc / step));
    acc -= steps * step;
    tick += steps * speed;
    refresh();
    return true;
  }

  function start(onChange) {
    stop();
    timer = setInterval(() => { const changed = update(performance.now()); const baked = flush(3); if (changed || baked) onChange?.(); }, 1000 / TICK_HZ);
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = 0;
  }

  function set(next = {}) {
    if (next.base != null) base = next.base >>> 0;
    if (next.layout != null) layout = String(next.layout);
    if (next.base != null || next.layout != null) seed = hash(base, layout);
    if (next.seed != null) seed = next.seed >>> 0;
    if (next.tick != null) tick = Math.max(0, Math.floor(next.tick));
    if (next.mode != null && MODES.includes(next.mode)) mode = next.mode;
    if ("range" in next) rangeChoice = next.range === "wide" || next.range === "plausible" ? next.range : null;
    if (next.speed != null) speed = Math.max(0, Math.floor(next.speed));
    if (next.paused != null) paused = Boolean(next.paused);
    if ("over" in next) overrides = next.over ?? null;
    if ("sky" in next) place = next.sky ?? null;
    if (next.quality != null && next.quality in QUALITY) { quality = next.quality; shared.lwE1.value.z = QUALITY[quality].level; }
    refresh();
    return state();
  }

  function focus(x, z) {
    focusPoint.set(x, 0, z);
    if (current) configureShadow(Boolean(current.plain));
  }

  function state() {
    return {seed, base, layout, tick, mode, range: range(), rangeChoice, speed, quality, paused, episode: current?.episode ?? 0, day: current?.day ?? 0, daylight: current?.daylight ?? 1, sunKelvin: current?.sun?.kelvin ?? 0, haze: current?.haze?.density ?? 0, pending: queue.length, layers: layers.size, bakes, mask: siteMaskInfo, zones: zoneStates.map(z => ({kind: z.kind, level: z.grade.level, wet: z.env.wet, dust: z.env.dust, fixtures: z.fixtures.intensity}))};
  }

  function recipes() {
    const seen = new Map();
    for (const material of pool.values()) {
      const r = material.userData.recipe;
      if (r) seen.set(material.userData.zone + ":" + material.userData.part.key, {zone: material.userData.zone, part: material.userData.part.key, family: r.family, range: r.range, seed: r.seed, traits: r.traits});
    }
    return [...seen.values()];
  }

  function dispose() {
    stop();
    for (const binding of bindings.splice(0)) restoreBinding(binding);
    for (const material of pool.values()) material.dispose();
    pool.clear();
    for (const item of [bakeTarget, scratch, noiseTarget, bakeMaterial, noiseMaterial, copyMaterial, blankSite]) item.dispose();
    if (shared.lwSite.value !== blankSite) shared.lwSite.value.dispose();
  }

  refresh();
  return {set, setSite, zoneAt, bind, release, withPlain, update, start, stop, focus, state, recipes, dispose, refresh, flush,
    get motionRate() { return paused || mode === "plain" ? 0 : speed; }, get sky() { return current?.sky ?? null; }, get weather() { return current?.sky ? exposedWeather(current.sky) : null; }, get place() { return place; },
    get look() { return current; }, get zones() { return zones; }, get zoneStates() { return zoneStates; }, get materials() { return pool; }, get siteMask() { return shared.lwSite.value; }};
}
