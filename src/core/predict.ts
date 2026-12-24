import { type V3, add, dot, len, norm, sub, scale } from './vec.ts';
import { bodyState, surfaceHeight, toFixed, type System, latLon } from './bodies.ts';
import { type Conic, kepler, orbitInfo, type OrbitInfo, timeToRadius, elementsToState } from './orbit.ts';
import type { Node } from './types.ts';
import { nodeVector } from './guidance.ts';

export interface RailEvent {
  t: number;
  type: 'exit' | 'enter' | 'air' | 'impact' | 'low' | 'scan' | 'none';
  body?: string;
}

/** Finds the first entry into a child's sphere of influence between t0 and t1. */
function scanChild(sys: System, c: Conic, o: OrbitInfo, id: string, t0: number, t1: number): number | null {
  const child = sys.bodies[id],
    mu = sys.bodies[c.body].mu,
    soi = child.soi,
    e = child.orbit!;
  // Only the band of radii the child can reach matters; jump over the rest of the orbit.
  const lowR = e.sma * (1 - e.ecc) - soi * 1.2,
    highR = e.sma * (1 + e.ecc) + soi * 1.2;
  const nextAt = (R: number, out: boolean, t: number): number => {
    const d = timeToRadius(o, R, out);
    if (d === null) return Infinity;
    let at = c.t + d;
    if (at < t) at += o.period;
    return at;
  };
  const gap = (t: number): V3 => sub(kepler(mu, c.r, c.v, t - c.t).r, elementsToState(mu, child.orbit!, t).r);
  let t = t0,
    d0 = gap(t);
  if (len(d0) < soi * (1 - 1e-9)) return null;
  while (t < t1) {
    const s = kepler(mu, c.r, c.v, t - c.t),
      rm = len(s.r);
    if (rm < lowR * 0.9999 || rm > highR * 1.0001) {
      t = rm < lowR ? nextAt(lowR, true, t) : nextAt(highR, false, t);
      if (!(t < t1)) return null;
      d0 = gap(t);
      continue;
    }
    const h = Math.min(t1 - t, Math.max(1, (0.03 * len(s.r)) / len(s.v))),
      d1 = gap(t + h);
    // Closest point assuming straight relative motion, widened for curvature.
    const step = sub(d1, d0),
      k = Math.min(1, Math.max(0, -dot(d0, step) / (dot(step, step) || 1)));
    if (len(d1) < soi || len(add(d0, scale(step, k))) < soi * 1.1) {
      let lo = t,
        hi = t + h,
        inside = len(d1) < soi ? t + h : -1;
      if (inside < 0) {
        for (let i = 0; i < 60; i++) {
          const a = lo + (hi - lo) / 3,
            b = hi - (hi - lo) / 3;
          if (len(gap(a)) < len(gap(b))) hi = b;
          else lo = a;
        }
        const m = (lo + hi) / 2;
        if (m > t + 1e-3 && len(gap(m)) < soi) inside = m;
      }
      if (inside > 0) {
        lo = t;
        hi = inside;
        for (let i = 0; i < 60 && hi - lo > 1e-6; i++) {
          const m = (lo + hi) / 2;
          if (len(gap(m)) < soi) hi = m;
          else lo = m;
        }
        return hi;
      }
    }
    t += h;
    d0 = d1;
  }
  return null;
}

export function impactTime(sys: System, c: Conic, o: OrbitInfo): number | null {
  const b = sys.bodies[c.body];
  let h = 0,
    ut = 0;
  for (let i = 0; i < 5; i++) {
    const dt = timeToRadius(o, Math.min(len(c.r), b.radius + h), false);
    if (dt === null) return null;
    ut = c.t + dt;
    h = surfaceHeight(b, norm(toFixed(b, kepler(b.mu, c.r, c.v, dt).r, ut)));
  }
  return ut;
}

/** Next event on an unpowered trajectory. With `predict`, terrain impact is solved instead of returning a low-altitude warning. */
export function nextEvent(sys: System, c: Conic, predict = false, only?: string, tMax = Infinity): RailEvent {
  const b = sys.bodies[c.body],
    o = orbitInfo(b.mu, c.r, c.v, c.t),
    r = len(c.r);
  let best: RailEvent = { t: Infinity, type: 'none' };
  const offer = (t: number | null, type: RailEvent['type'], body?: string): void => {
    if (t !== null && t < best.t) best = { t, type, body };
  };
  const at = (R: number, out: boolean): number | null => {
    const d = timeToRadius(o, R, out);
    return d === null ? null : c.t + d;
  };
  if (b.parent && !(o.ap < b.soi)) offer(at(b.soi, true) ?? (r >= b.soi ? c.t : null), 'exit', b.parent);
  if (b.atm) {
    if (r > b.radius + b.atm.height) offer(at(b.radius + b.atm.height, false), 'air');
  } else if (predict) {
    if (o.pe < b.radius + b.relief) offer(impactTime(sys, c, o), 'impact');
  } else {
    const low = b.radius + b.relief + 500;
    if (o.pe < low) {
      if (r > low) offer(at(low, false), 'low');
      else offer(c.t + Math.max(0.5, (0.3 * Math.max(0, r - b.radius - surfaceHeight(b, norm(toFixed(b, c.r, c.t))))) / len(c.v)), 'low');
    }
  }
  // Nearly parabolic bound orbits have periods of billions of years: look at most 1e9 s ahead at a time.
  const window = Math.min(best.t, tMax, c.t + (Number.isFinite(o.period) ? Math.min(o.period, 1e9) : Infinity));
  let watch = false;
  for (const id of sys.children[c.body]) {
    if (only && id !== only) continue;
    const e = sys.bodies[id].orbit!,
      soi = sys.bodies[id].soi;
    if (o.pe > e.sma * (1 + e.ecc) + soi || o.ap < e.sma * (1 - e.ecc) - soi) continue;
    watch = true;
    offer(scanChild(sys, c, o, id, c.t, Number.isFinite(Math.min(window, best.t)) ? Math.min(window, best.t) : c.t + 3e8), 'enter', id);
  }
  if (watch && best.type === 'none') best = { t: window, type: 'scan' };
  return best;
}

/** Converts a conic across a sphere-of-influence boundary at time t. */
export function transition(sys: System, c: Conic, ev: RailEvent): Conic {
  const s = kepler(sys.bodies[c.body].mu, c.r, c.v, ev.t - c.t);
  if (ev.type === 'exit') {
    const p = bodyState(sys, c.body, ev.t);
    return { body: ev.body!, t: ev.t, r: add(s.r, p.r), v: add(s.v, p.v) };
  }
  const p = bodyState(sys, ev.body!, ev.t);
  return { body: ev.body!, t: ev.t, r: sub(s.r, p.r), v: sub(s.v, p.v) };
}

export interface Patch {
  conic: Conic;
  o: OrbitInfo;
  end: number;
  reason: RailEvent['type'] | 'node' | 'orbit';
  next?: string;
}

export function predict(sys: System, start: Conic, nodes: Node[], opts: { patches?: number; revs?: number; only?: string } = {}): Patch[] {
  const out: Patch[] = [],
    left = [...nodes].sort((a, b) => a.ut - b.ut);
  let c = start;
  for (let i = 0; i < (opts.patches ?? 6); i++) {
    const mu = sys.bodies[c.body].mu,
      o = orbitInfo(mu, c.r, c.v, c.t),
      node = left[0];
    let probe = c,
      ev = nextEvent(sys, probe, true, opts.only, node?.ut);
    for (let k = 1; ev.type === 'scan' && (k < (opts.revs ?? 1) || (node && ev.t < node.ut)) && k < 400; k++) {
      const s = kepler(mu, c.r, c.v, ev.t - c.t);
      probe = { body: c.body, t: ev.t, ...s };
      ev = nextEvent(sys, probe, true, opts.only, node?.ut);
    }
    if ((node && node.ut < ev.t) || (node && (ev.type === 'scan' || ev.type === 'none'))) {
      const n = nodeVector(mu, c.r, c.v, c.t, node);
      out.push({ conic: c, o, end: node.ut, reason: 'node' });
      c = { body: c.body, t: node.ut, r: n.r, v: add(n.v, n.dv) };
      left.shift();
      continue;
    }
    if (ev.type === 'none' || ev.type === 'scan') {
      out.push({ conic: c, o, end: Infinity, reason: 'orbit' });
      break;
    }
    out.push({ conic: c, o, end: ev.t, reason: ev.type, next: ev.body });
    if (ev.type !== 'exit' && ev.type !== 'enter') break;
    c = transition(sys, c, ev);
  }
  return out;
}

export function impactPoint(sys: System, p: Patch): { lat: number; lon: number } {
  const b = sys.bodies[p.conic.body];
  return latLon(b, kepler(b.mu, p.conic.r, p.conic.v, p.end - p.conic.t).r, p.end);
}
