import { type V3, add, clamp, len, norm, scale, sub, dot } from './vec.ts';
import { type Body, bodyAbs } from './bodies.ts';
import { hash01, rng } from './rng.ts';
import type { Universe, Vessel } from './types.ts';
import { kindOf } from './faults.ts';
import { shown } from './instruments.ts';
import { natural } from './vessel.ts';

export const DAY = 21549;
/** Switchable departures from the nominal world. */
export interface Realism {
  failures: boolean;
  lifeSupport: boolean;
  storms: boolean;
  winds: boolean;
  loads: boolean;
  engines: boolean;
  comms: boolean;
  /** Failures show only as deviating readings. Present only when on, so other modes keep their state hashes. */ hidden?: boolean;
}
export const CLASSIC: Realism = {
  failures: false,
  lifeSupport: false,
  storms: false,
  winds: false,
  loads: false,
  engines: false,
  comms: false,
};
export const REALISTIC: Realism = { failures: true, lifeSupport: true, storms: true, winds: true, loads: true, engines: true, comms: true };
export const EXPERT: Realism = { ...REALISTIC, hidden: true };

// ---- Wind and dust ----------------------------------------------------------------

/** Smooth value in 0..1 that wanders over `period` seconds. */
const drift = (seed: number, k: number, t: number, period: number): number => {
  const x = t / period,
    i = Math.floor(x),
    f = x - i,
    a = hash01(seed, `w${k}:${i}`),
    b = hash01(seed, `w${k}:${i + 1}`);
  return a + (b - a) * f * f * (3 - 2 * f);
};
/** Wind towards east and north, m/s. Strongest in a jet at about a sixth of the atmosphere's height. */
export function wind(seed: number, b: Body, alt: number, t: number): { east: number; north: number } {
  if (!b.atm || alt >= b.atm.height) return { east: 0, north: 0 };
  const s = seed * 31 + b.seed,
    h = Math.max(0, alt) / b.atm.height,
    H = 3 * 3600;
  const ground = 1 + 9 * drift(s, 1, t, H) ** 1.5,
    jet = 12 + 63 * drift(s, 2, t, 2 * H) ** 1.7,
    w = (h - 0.16) / 0.07;
  const speed = (ground * Math.min(1, 0.5 + h * 20) + jet * Math.exp(-w * w)) * clamp((1 - h) * 3, 0, 1);
  const a = 2 * Math.PI * (drift(s, 3, t, 4 * H) * 1.2 + 0.4 * h);
  return { east: speed * Math.cos(a), north: speed * Math.sin(a) };
}
export function windVector(u: Universe, b: Body, r: V3, alt: number): V3 {
  if (!u.realism.winds || !b.atm || alt >= b.atm.height) return [0, 0, 0];
  const w = wind(u.sys.seed, b, alt, u.ut),
    up = norm(r),
    e: V3 = Math.hypot(up[0], up[1]) < 1e-6 ? [0, 1, 0] : norm([-up[1], up[0], 0]);
  const n: V3 = [up[1] * e[2] - up[2] * e[1], up[2] * e[0] - up[0] * e[2], up[0] * e[1] - up[1] * e[0]];
  return add(scale(e, w.east), scale(n, w.north));
}
/** Share of sunlight reaching the surface through suspended dust. */
export function dustFactor(u: Universe, body: string, t = u.ut): number {
  if (!u.realism.winds || body !== 'rusk') return 1;
  const d = drift(u.sys.seed, 9, t, 25 * DAY);
  return d < 0.68 ? 1 : Math.max(0.12, 1 - (d - 0.68) * 7);
}

// ---- Solar flares -------------------------------------------------------------------

export interface Flare {
  start: number;
  end: number;
  level: number;
}
const table = new Map<number, Flare[]>();
/** Flares from the seeded schedule plus any set by the mission. */
export function flares(u: Universe): Flare[] {
  // Forecasts run on copies that hold only the flares already announced.
  if (!u.realism.storms) return u.flares;
  let l = table.get(u.sys.seed);
  if (!l) {
    const r = rng(u.sys.seed ^ 0xf1a7e);
    let t = (3 + 12 * r()) * DAY;
    l = [];
    while (t < 4000 * DAY) {
      const s = { start: t, end: t + (0.3 + 0.9 * r()) * DAY, level: 1 + Math.floor(4 * r() ** 1.6) };
      l.push(s);
      t = s.end + (8 + 26 * r()) * DAY;
    }
    table.set(u.sys.seed, l);
  }
  return u.flares.length ? [...u.flares, ...l] : l;
}
export const activeFlare = (u: Universe, t = u.ut): Flare | null =>
  flares(u)
    .filter((f) => t >= f.start && t < f.end)
    .sort((a, b) => b.level - a.level)[0] ?? null;
/** Assumed for a free asteroid in forecasts, kg on top of the empty rock. */
const NOMINAL_ORE = 130e3;
/**
 * Removes everything the caller must not learn from a forecast: failures not yet shown and flares not yet announced.
 * The copy starts from what the instruments indicate, with undiagnosed parts healthy.
 */
export function blind(u: Universe, weather = true): void {
  u.mission = { ...u.mission, sealed: true };
  u.flares = weather ? flares(u).filter((f) => u.ut < f.end && f.start <= u.ut + DAY) : [];
  u.realism = { ...u.realism, failures: false, storms: false };
  for (const v of u.vessels) {
    // What an asteroid weighs is not known before something holds it.
    if (natural(v)) {
      for (const p of v.parts) p.res = { ...p.res, ore: NOMINAL_ORE };
      v.rev++;
    }
    const seen = shown(v);
    if (seen !== v) {
      v.q = seen.q;
      v.parts.forEach((p, i) => {
        p.res = { ...seen.parts[i].res };
        if (p.ail && (!p.ail.found || kindOf(p.ail.cause).sensor)) p.ail = undefined;
      });
      v.rev++;
    }
    for (const p of v.parts) {
      p.fate = undefined;
      if (p.fault === 'leak' && !p.told) p.fault = undefined;
    }
  }
}
/** Flares starting within the warning time. */
export const warnedFlares = (u: Universe, ahead = DAY): Flare[] => flares(u).filter((f) => f.start > u.ut && f.start <= u.ut + ahead);
export function flareEdge(u: Universe): number {
  let e = Infinity;
  for (const f of flares(u)) {
    if (f.start > u.ut) e = Math.min(e, f.start - DAY > u.ut ? f.start - DAY : f.start);
    if (f.end > u.ut) e = Math.min(e, f.end);
  }
  return e;
}

/** Direction from the vessel to the star. */
export const sunDir = (u: Universe, v: Vessel): V3 => scale(norm(add(bodyAbs(u.sys, v.body, u.ut).r, v.r)), -1);
export const inShadow = (u: Universe, v: Vessel): boolean => {
  const b = u.sys.bodies[v.body];
  if (b.kind === 'star') return false;
  const s = sunDir(u, v),
    k = dot(v.r, s);
  return k < 0 && len(sub(v.r, scale(s, k))) < b.radius;
};
