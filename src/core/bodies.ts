import { type V3, add, len, norm, rotZ, TAU, DEG, clamp } from './vec.ts';
import { type Elements, elementsToState } from './orbit.ts';
import { hash01, rng } from './rng.ts';

export interface Atmosphere {
  /** Top of atmosphere, m. */ height: number;
  /** Surface pressure, Pa. */ p0: number;
  /** Scale height, m. */ scale: number;
  t0: number;
  tMin: number;
  lapse: number;
  /** Molar mass, kg/mol. */ molar: number;
  oxygen?: boolean;
}

export interface Body {
  id: string;
  name: string;
  kind: 'star' | 'planet' | 'moon';
  parent: string | null;
  mu: number;
  radius: number;
  soi: number;
  rotPeriod: number;
  rot0: number;
  orbit: Elements | null;
  atm: Atmosphere | null;
  /** Peak terrain height above datum, m. */ relief: number;
  ocean: boolean;
  surface: boolean;
  hue: string;
  /** Science multiplier. */ sci: number;
  note: string;
  seed: number;
}

export interface System {
  seed: number;
  bodies: Record<string, Body>;
  order: string[];
  children: Record<string, string[]>;
  home: string;
  star: string;
}

export const LAUNCH_SITE = { lat: 0, lon: 0, alt: 72 };
export const SOLAR_REF = 1.36e10;

type Row = Omit<Body, 'soi' | 'rot0' | 'orbit' | 'kind' | 'seed' | 'rotPeriod'> & {
  rot: number;
  el?: [sma: number, ecc: number, incDeg: number];
};
const rows: Row[] = [
  {
    id: 'aurel',
    name: 'Aurel',
    parent: null,
    mu: 1.1723e18,
    radius: 2.61e8,
    rot: 432000,
    atm: null,
    relief: 0,
    ocean: false,
    surface: false,
    hue: '#ffd27a',
    sci: 10,
    note: 'The star.',
  },
  {
    id: 'cinder',
    name: 'Cinder',
    parent: 'aurel',
    mu: 1.72e11,
    radius: 255e3,
    rot: 1.21e6,
    el: [5.31e9, 0.19, 6.8],
    atm: null,
    relief: 6200,
    ocean: false,
    surface: true,
    hue: '#8a6a55',
    sci: 9,
    note: 'Scorched inner planet. High delta-v to reach, airless.',
  },
  {
    id: 'veil',
    name: 'Veil',
    parent: 'aurel',
    mu: 7.95e12,
    radius: 690e3,
    rot: 80500,
    el: [9.92e9, 0.012, 2.1],
    atm: { height: 90000, p0: 480000, scale: 7100, t0: 420, tMin: 165, lapse: 0.0062, molar: 0.043 },
    relief: 6500,
    ocean: true,
    surface: true,
    hue: '#7a4fa3',
    sci: 6,
    note: 'Dense atmosphere, strong gravity. Easy to land on, very hard to leave.',
  },
  {
    id: 'mote',
    name: 'Mote',
    parent: 'veil',
    mu: 9.1e6,
    radius: 14e3,
    rot: 28255,
    el: [3.2e7, 0.5, 12],
    atm: null,
    relief: 900,
    ocean: false,
    surface: true,
    hue: '#a38f7a',
    sci: 8,
    note: 'Captured asteroid with almost no gravity.',
  },
  {
    id: 'tellus',
    name: 'Tellus',
    parent: 'aurel',
    mu: 3.5316e12,
    radius: 600e3,
    rot: 21549,
    el: [1.36e10, 0, 0],
    atm: { height: 70000, p0: 101325, scale: 5600, t0: 288, tMin: 215, lapse: 0.0065, molar: 0.029, oxygen: true },
    relief: 5200,
    ocean: true,
    surface: true,
    hue: '#3f7fbf',
    sci: 1,
    note: 'Home world. The launch site is on the equator at longitude 0.',
  },
  {
    id: 'luma',
    name: 'Luma',
    parent: 'tellus',
    mu: 7.05e10,
    radius: 208e3,
    rot: 0,
    el: [1.16e7, 0, 0],
    atm: null,
    relief: 4600,
    ocean: false,
    surface: true,
    hue: '#a9a9a4',
    sci: 4,
    note: 'Large nearby moon, tidally locked, in the equatorial plane.',
  },
  {
    id: 'pip',
    name: 'Pip',
    parent: 'tellus',
    mu: 1.92e9,
    radius: 63e3,
    rot: 40400,
    el: [4.55e7, 0, 5.6],
    atm: null,
    relief: 2600,
    ocean: false,
    surface: true,
    hue: '#a8d8c4',
    sci: 5,
    note: 'Small distant ice moon on an inclined orbit; very low gravity.',
  },
  {
    id: 'rusk',
    name: 'Rusk',
    parent: 'aurel',
    mu: 3.21e11,
    radius: 328e3,
    rot: 65500,
    el: [2.11e10, 0.048, 0.4],
    atm: { height: 50000, p0: 7100, scale: 5800, t0: 235, tMin: 150, lapse: 0.0025, molar: 0.043 },
    relief: 7800,
    ocean: false,
    surface: true,
    hue: '#b5522e',
    sci: 7,
    note: 'Cold desert planet with a thin atmosphere; parachutes alone rarely suffice.',
  },
  {
    id: 'thorn',
    name: 'Thorn',
    parent: 'rusk',
    mu: 1.79e10,
    radius: 127e3,
    rot: 0,
    el: [3.3e6, 0.02, 0.3],
    atm: null,
    relief: 5500,
    ocean: false,
    surface: true,
    hue: '#77716b',
    sci: 7,
    note: 'Large close moon of Rusk that often interferes with low arrivals.',
  },
  {
    id: 'drift',
    name: 'Drift',
    parent: 'aurel',
    mu: 2.2e10,
    radius: 141e3,
    rot: 34800,
    el: [4.12e10, 0.14, 5.1],
    atm: null,
    relief: 4200,
    ocean: false,
    surface: true,
    hue: '#9b958c',
    sci: 8,
    note: 'Lonely dwarf planet on an inclined eccentric orbit.',
  },
  {
    id: 'goliath',
    name: 'Goliath',
    parent: 'aurel',
    mu: 2.79e14,
    radius: 5.9e6,
    rot: 36000,
    el: [6.95e10, 0.052, 1.35],
    atm: { height: 200000, p0: 1.5e6, scale: 16000, t0: 200, tMin: 160, lapse: 0.0002, molar: 0.0022 },
    relief: 0,
    ocean: false,
    surface: false,
    hue: '#5f9e4a',
    sci: 7,
    note: 'Gas giant with three major moons. No surface; its gravity is useful for slingshots.',
  },
  {
    id: 'nerei',
    name: 'Nerei',
    parent: 'goliath',
    mu: 1.92e12,
    radius: 495e3,
    rot: 0,
    el: [2.75e7, 0, 0],
    atm: { height: 50000, p0: 62000, scale: 5100, t0: 277, tMin: 200, lapse: 0.005, molar: 0.029, oxygen: true },
    relief: 5000,
    ocean: true,
    surface: true,
    hue: '#2d5a8c',
    sci: 8,
    note: 'Ocean moon with breathable air.',
  },
  {
    id: 'frost',
    name: 'Frost',
    parent: 'goliath',
    mu: 2.1e11,
    radius: 303e3,
    rot: 0,
    el: [4.35e7, 0, 0],
    atm: null,
    relief: 7000,
    ocean: false,
    surface: true,
    hue: '#c9e4f0',
    sci: 8,
    note: 'Airless ice moon.',
  },
  {
    id: 'boulder',
    name: 'Boulder',
    parent: 'goliath',
    mu: 2.75e12,
    radius: 595e3,
    rot: 0,
    el: [6.9e7, 0, 0.03],
    atm: null,
    relief: 9500,
    ocean: false,
    surface: true,
    hue: '#8d7f73',
    sci: 9,
    note: 'Airless moon as large as home; landing costs over 2.3 km/s each way.',
  },
  {
    id: 'umber',
    name: 'Umber',
    parent: 'aurel',
    mu: 7.6e10,
    radius: 214e3,
    rot: 19460,
    el: [9.15e10, 0.25, 6.2],
    atm: null,
    relief: 4500,
    ocean: false,
    surface: true,
    hue: '#d9cfc2',
    sci: 10,
    note: 'Frozen outpost at the edge of the system.',
  },
];

/** Builds the star system. The seed changes orbital phases and orientations only. */
/** A shifted world changes mass by up to 15% and orbit size by up to 10% for every body except the star and home. */
export function makeSystem(seed: number, shifted = false): System {
  const rand = rng(seed ^ 0x5eed);
  const bodies: Record<string, Body> = {},
    children: Record<string, string[]> = {},
    order: string[] = [];
  const shift = (id: string, key: string, by: number): number =>
    shifted && id !== 'tellus' && id !== 'aurel' ? 1 + by * (2 * hash01(seed, `world/${id}/${key}`) - 1) : 1;
  rows.forEach((plain, i) => {
    const row = {
        ...plain,
        mu: plain.mu * shift(plain.id, 'mu', 0.15),
        el: plain.el && ([plain.el[0] * shift(plain.id, 'sma', 0.1), plain.el[1], plain.el[2]] as typeof plain.el),
      },
      { rot, el, ...rest } = row,
      parent = row.parent ? bodies[row.parent] : null;
    let orbit: Elements | null = null,
      soi = Infinity,
      rotPeriod = rot;
    if (parent && el) {
      orbit = { sma: el[0], ecc: el[1], inc: el[2] * DEG, lan: rand() * TAU, argp: rand() * TAU, m0: rand() * TAU, epoch: 0 };
      soi = el[0] * Math.pow(row.mu / parent.mu, 0.4);
      if (!rot) rotPeriod = TAU / Math.sqrt(parent.mu / el[0] ** 3);
    }
    bodies[row.id] = {
      ...rest,
      kind: !parent ? 'star' : parent.parent ? 'moon' : 'planet',
      orbit,
      soi,
      rotPeriod,
      rot0: rand() * TAU,
      seed: i + 1,
    };
    children[row.id] = [];
    if (parent) children[parent.id].push(row.id);
    order.push(row.id);
  });
  // Start missions in the morning at the launch site.
  const home = bodies.tellus,
    p = bodyState({ bodies } as System, 'tellus', 0).r;
  home.rot0 = Math.atan2(-p[1], -p[0]) - 50 * DEG;
  return { seed, bodies, order, children, home: 'tellus', star: 'aurel' };
}

/** State of a body relative to its parent. */
export function bodyState(sys: System, id: string, t: number): { r: V3; v: V3 } {
  const b = sys.bodies[id];
  return b.orbit ? elementsToState(sys.bodies[b.parent!].mu, b.orbit, t) : { r: [0, 0, 0], v: [0, 0, 0] };
}

/** State of a body in the star-centred frame. */
export function bodyAbs(sys: System, id: string, t: number): { r: V3; v: V3 } {
  let r: V3 = [0, 0, 0],
    v: V3 = [0, 0, 0];
  for (let b: string | null = id; b; b = sys.bodies[b].parent) {
    const s = bodyState(sys, b, t);
    r = add(r, s.r);
    v = add(v, s.v);
  }
  return { r, v };
}

export const rotAngle = (b: Body, t: number): number => b.rot0 + (TAU * (t % b.rotPeriod)) / b.rotPeriod;
export const spin = (b: Body): V3 => [0, 0, TAU / b.rotPeriod];
export const toFixed = (b: Body, r: V3, t: number): V3 => rotZ(r, -rotAngle(b, t));
export const toInertial = (b: Body, r: V3, t: number): V3 => rotZ(r, rotAngle(b, t));
export const latLonDir = (lat: number, lon: number): V3 => [
  Math.cos(lat * DEG) * Math.cos(lon * DEG),
  Math.cos(lat * DEG) * Math.sin(lon * DEG),
  Math.sin(lat * DEG),
];
export function latLon(b: Body, r: V3, t: number): { lat: number; lon: number } {
  const f = toFixed(b, r, t);
  return { lat: Math.asin(clamp(f[2] / len(f), -1, 1)) / DEG, lon: Math.atan2(f[1], f[0]) / DEG };
}

function hash(x: number, y: number, z: number, s: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2147483647) ^ Math.imul(s, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
export function noise3(x: number, y: number, z: number, s: number): number {
  const xi = Math.floor(x),
    yi = Math.floor(y),
    zi = Math.floor(z);
  const fx = x - xi,
    fy = y - yi,
    fz = z - zi;
  const u = fx * fx * (3 - 2 * fx),
    v = fy * fy * (3 - 2 * fy),
    w = fz * fz * (3 - 2 * fz);
  const l = (a: number, b: number, t: number): number => a + (b - a) * t;
  return l(
    l(l(hash(xi, yi, zi, s), hash(xi + 1, yi, zi, s), u), l(hash(xi, yi + 1, zi, s), hash(xi + 1, yi + 1, zi, s), u), v),
    l(l(hash(xi, yi, zi + 1, s), hash(xi + 1, yi, zi + 1, s), u), l(hash(xi, yi + 1, zi + 1, s), hash(xi + 1, yi + 1, zi + 1, s), u), v),
    w,
  );
}

/** Terrain height above datum for a body-fixed unit direction; negative under an ocean. */
export function terrain(b: Body, d: V3): number {
  if (!b.surface) return 0;
  let h = 0,
    amp = 0.55,
    f = 2.2;
  for (let i = 0; i < 6; i++) {
    h += amp * noise3(d[0] * f + 17.3, d[1] * f - 5.1, d[2] * f + 9.7, b.seed * 31 + i);
    amp *= 0.42;
    f *= 3.1;
  }
  h = clamp((h - 0.22) / 0.5, 0, 1);
  let alt = b.ocean ? (h - 0.42) * b.relief * 1.7 : h * h * b.relief;
  if (b.id === 'tellus') {
    // Graded plain around the launch site.
    const arc = Math.acos(clamp(d[0], -1, 1)) * b.radius,
      k = clamp((arc - 4000) / 40000, 0, 1);
    alt = LAUNCH_SITE.alt + (alt - LAUNCH_SITE.alt) * k * k * (3 - 2 * k);
  }
  return alt;
}
/** Height of the solid or liquid surface. */
export const surfaceHeight = (b: Body, dir: V3): number => (b.ocean ? Math.max(0, terrain(b, dir)) : terrain(b, dir));

/** Upward surface normal, body-fixed, sampled over 20 m. */
export function surfaceNormal(b: Body, d: V3): V3 {
  const e = norm([-d[1], d[0], 1e-12]),
    n = norm([d[1] * e[2] - d[2] * e[1], d[2] * e[0] - d[0] * e[2], d[0] * e[1] - d[1] * e[0]]);
  const s = 10 / b.radius,
    at = (v: V3, k: number): number => surfaceHeight(b, norm([d[0] + v[0] * k, d[1] + v[1] * k, d[2] + v[2] * k]));
  const x = (at(e, s) - at(e, -s)) / 20,
    y = (at(n, s) - at(n, -s)) / 20;
  return norm([d[0] - e[0] * x - n[0] * y, d[1] - e[1] * x - n[1] * y, d[2] - e[2] * x - n[2] * y]);
}
/** Terrain slope in degrees. */
export const slope = (b: Body, d: V3): number => {
  const n = surfaceNormal(b, d);
  return Math.acos(clamp(n[0] * d[0] + n[1] * d[1] + n[2] * d[2], -1, 1)) / DEG;
};

export interface Site {
  latitude: number;
  longitude: number;
  slope: number;
  height: number;
}
/** Gentlest separate spots within `range` degrees, from a fixed sampling pattern. Land only. */
export function flattest(b: Body, lat: number, lon: number, range: number, count = 1): Site[] {
  const all: Site[] = [],
    n = range > 5 ? 2500 : 500;
  for (let i = 0; i < n; i++) {
    const r = range * Math.sqrt(i / n),
      a = i * 2.399963,
      la = clamp(lat + r * Math.sin(a), -89.9, 89.9),
      lo = lon + (r * Math.cos(a)) / Math.cos(la * DEG),
      d = latLonDir(la, lo);
    if (b.ocean && terrain(b, d) < 0) continue;
    all.push({
      latitude: +la.toFixed(3),
      longitude: +(((((lo + 540) % 360) + 360) % 360) - 180).toFixed(3),
      slope: slope(b, d),
      height: terrain(b, d),
    });
  }
  all.sort((x, y) => x.slope - y.slope);
  const out: Site[] = [];
  for (const s of all) {
    if (out.length >= count) break;
    if (out.every((o) => Math.hypot(o.latitude - s.latitude, (o.longitude - s.longitude) * Math.cos(s.latitude * DEG)) > range / 6))
      out.push(s);
  }
  return out;
}

export function biome(b: Body, r: V3, t: number): string {
  if (!b.surface) return b.kind === 'star' ? 'Corona' : 'Cloud tops';
  const d = norm(toFixed(b, r, t)),
    h = terrain(b, d),
    lat = Math.abs(d[2]);
  if (lat > 0.94) return 'Polar ice';
  if (b.ocean && h <= 0) return 'Ocean';
  if (b.ocean && h < 60) return 'Shores';
  const x = h / b.relief;
  if (b.atm) return x > 0.55 ? 'Mountains' : x > 0.28 ? 'Highlands' : lat < 0.25 ? 'Equatorial plains' : 'Lowlands';
  return x > 0.55 ? 'Highlands' : x > 0.25 ? 'Midlands' : x > 0.06 ? 'Craters' : 'Mare';
}

/** Ore yield relative to the reference drill rate, 0.1 to 2.5. Polar ground of airless bodies is richest. */
export function richness(b: Body, d: V3): number {
  const n = noise3(d[0] * 5 + 3.3, d[1] * 5 - 7.7, d[2] * 5 + 1.9, b.seed * 97),
    pole = b.atm ? 0 : Math.max(0, Math.abs(d[2]) - 0.8) * 3;
  return clamp(n * n * 2.4 + pole, 0.1, 2.5);
}

/** Richest ore near a point, with the slope there. */
export function richest(
  b: Body,
  lat: number,
  lon: number,
  range: number,
): { latitude: number; longitude: number; richness: number; slope: number }[] {
  const l = Array.from({ length: 600 }, (_, i) => {
    const r = range * Math.sqrt(i / 600),
      a = i * 2.399963,
      la = clamp(lat + r * Math.sin(a), -89.9, 89.9),
      lo = lon + (r * Math.cos(a)) / Math.cos(la * DEG),
      d = latLonDir(la, lo);
    return {
      latitude: +la.toFixed(3),
      longitude: +(((((lo + 540) % 360) + 360) % 360) - 180).toFixed(3),
      richness: richness(b, d),
      slope: slope(b, d),
      wet: b.ocean && terrain(b, d) < 0,
    };
  });
  return l
    .filter((x) => !x.wet && x.slope < 12)
    .sort((x, y) => y.richness - x.richness)
    .slice(0, 3)
    .map(({ wet, ...x }) => {
      void wet;
      return x;
    });
}

export interface Air {
  p: number;
  rho: number;
  T: number;
  sound: number;
}
const VACUUM: Air = { p: 0, rho: 0, T: 4, sound: 300 };
export function air(b: Body, alt: number): Air {
  const a = b.atm;
  if (!a || alt >= a.height) return VACUUM;
  const h = Math.max(alt, -1000),
    edge = Math.exp(-a.height / a.scale);
  const p = (a.p0 * (Math.exp(-h / a.scale) - edge)) / (1 - edge),
    T = Math.max(a.tMin, a.t0 - a.lapse * h);
  return { p, T, rho: (p * a.molar) / (8.314 * T), sound: Math.sqrt((1.4 * 8.314 * T) / a.molar) };
}
