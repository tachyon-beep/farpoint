import { type V3, add, angleBetween, cross, DEG, dot, len, mod, norm, scale, sub, TAU } from './vec.ts';
import { bodyState } from './bodies.ts';
import { type Conic, elementsToState, kepler, lambert, orbitInfo, timeToAnomaly, timeToRadius } from './orbit.ts';
import type { Node, Universe, Vessel } from './types.ts';
import { orbitFrame } from './telemetry.ts';
import { nextEvent, type Patch, predict } from './predict.ts';

type Burn = Pick<Node, 'ut' | 'prograde' | 'normal' | 'radial'>;
export const conicOf = (u: Universe, v: Vessel): Conic => ({ body: v.body, t: u.ut, r: v.r, v: v.v });
/** Expresses an inertial delta-v in prograde, normal and radial parts. */
export function toNode(ut: number, r: V3, v: V3, dv: V3): Burn {
  const f = orbitFrame(r, v);
  return { ut, prograde: dot(dv, f.P), normal: dot(dv, f.N), radial: dot(dv, f.R) };
}
export const nodeDv = (n: Burn): number => Math.hypot(n.prograde, n.normal, n.radial);

/** Minimum separation from another vessel about the same body within `span` seconds. */
export function closestApproach(
  u: Universe,
  v: Vessel,
  o: Vessel,
  span: number,
  conic = conicOf(u, v),
): { ut: number; dist: number; speed: number } {
  const mu = u.sys.bodies[v.body].mu;
  const at = (t: number): { d: number; s: number } => {
    const a = kepler(mu, conic.r, conic.v, t - conic.t),
      b = kepler(mu, o.r, o.v, t - u.ut);
    return { d: len(sub(a.r, b.r)), s: len(sub(a.v, b.v)) };
  };
  const n = 400,
    h = span / n;
  let best = 0,
    bd = Infinity;
  for (let i = 0; i <= n; i++) {
    const d = at(conic.t + i * h).d;
    if (d < bd) {
      bd = d;
      best = i;
    }
  }
  let lo = conic.t + Math.max(0, best - 1) * h,
    hi = conic.t + Math.min(n, best + 1) * h;
  for (let i = 0; i < 50; i++) {
    const a = lo + (hi - lo) / 3,
      b = hi - (hi - lo) / 3;
    if (at(a).d < at(b).d) hi = b;
    else lo = a;
  }
  const t = (lo + hi) / 2,
    x = at(t);
  return { ut: t, dist: x.d, speed: x.s };
}

/** Cheapest two-burn intercept of a vessel about the same body. */
export function planIntercept(
  u: Universe,
  v: Vessel,
  o: Vessel,
  within = Infinity,
): { node: Burn; arrive: number; dv1: number; dv2: number } | null {
  const b = u.sys.bodies[v.body],
    mu = b.mu,
    me = orbitInfo(mu, v.r, v.v, u.ut),
    it = orbitInfo(mu, o.r, o.v, u.ut);
  if (!Number.isFinite(it.period)) return null;
  const safe = b.radius + (b.atm?.height ?? b.relief) * 1.02,
    mine = Number.isFinite(me.period) ? me.period : it.period,
    P = Math.max(mine, it.period),
    hoh = Math.PI * Math.sqrt((((me.sma > 0 ? me.sma : it.sma) + it.sma) / 2) ** 3 / mu);
  const syn = Math.min(12 * P, Math.max(2 * P, 1 / Math.abs(1 / mine - 1 / it.period + 1e-12)));
  // Arrive before the target leaves this orbit or falls out of it.
  const fate = nextEvent(u.sys, conicOf(u, o), true),
    last = Math.min(
      u.ut + within,
      fate.type === 'scan' || fate.type === 'none'
        ? Infinity
        : fate.t - Math.max(600, fate.type === 'air' || fate.type === 'impact' ? 0.2 * (fate.t - u.ut) : 0),
    );
  let best: { t: number; f: number; c: number; v1: V3; dv1: number; dv2: number } | null = null;
  const test = (t: number, f: number): void => {
    if (t < u.ut + 30 || f < 60 || t + f > last) return;
    const a = kepler(mu, v.r, v.v, t - u.ut),
      c = kepler(mu, o.r, o.v, t + f - u.ut),
      l = lambert(mu, a.r, c.r, f, me.h);
    if (!l) return;
    const dv1 = len(sub(l.v1, a.v)),
      dv2 = len(sub(c.v, l.v2)),
      cost = dv1 + dv2 + (t - u.ut) * 1e-4;
    if (best && cost >= best.c) return;
    const inbound = dot(a.r, l.v1) < 0 || dot(c.r, l.v2) > 0;
    if (inbound && orbitInfo(mu, a.r, l.v1).pe < safe) return;
    // The transfer must not run through a moon's sphere of influence.
    if (u.sys.children[b.id].length) {
      const e = nextEvent(u.sys, { body: b.id, t, r: a.r, v: l.v1 }, true);
      if (e.type === 'enter' && e.t < t + f) return;
    }
    best = { t, f, c: cost, v1: l.v1, dv1, dv2 };
  };
  const span = Math.min(syn * 1.1, last - u.ut),
    step = Math.min(P / 40, Math.max(mine / 24, span / 1500));
  for (let t = u.ut + 60; t < u.ut + span; t += step)
    for (const k of [
      0.04, 0.07, 0.11, 0.16, 0.22, 0.28, 0.35, 0.43, 0.51, 0.59, 0.67, 0.75, 0.83, 0.91, 0.99, 1.07, 1.15, 1.23, 1.35, 1.5, 1.7,
    ])
      test(t, hoh * k);
  if (!best) return null;
  for (let s = 1, i = 0; i < 9; i++, s *= 0.5) {
    const { t, f } = best as { t: number; f: number };
    for (const a of [-1, -0.5, 0, 0.5, 1]) for (const c of [-1, -0.5, 0, 0.5, 1]) test(t + a * s * step, f + c * s * hoh * 0.08);
  }
  const w = best as { t: number; f: number; v1: V3; dv1: number; dv2: number },
    a = kepler(mu, v.r, v.v, w.t - u.ut);
  return { node: toNode(w.t, a.r, a.v, sub(w.v1, a.v)), arrive: w.t + w.f, dv1: w.dv1, dv2: w.dv2 };
}

// ---- Node optimisation --------------------------------------------------

export interface Goal {
  body: string;
  periapsis?: number;
  apoapsis?: number;
  inclination?: number;
  period?: number;
}
/** Outcome of a node against a goal: the arrival patch when the body is reached, else the miss distance. */
export function assess(
  u: Universe,
  c: Conic,
  before: Node[],
  n: Burn,
  goal: Goal,
  patches = 6,
): { patch: Patch | null; miss: number; all: Patch[] } {
  const sys = u.sys,
    all = predict(sys, c, [...before, { id: 0, ...n }], { patches, only: undefined });
  const after = all.filter((p) => p.conic.t >= n.ut - 1e-6),
    there = after.filter((p) => p.conic.body === goal.body);
  // Prefer the leg that actually reaches periapsis over one that leaves again first.
  const patch =
    there.find((p) => p.reason === 'air' || p.reason === 'impact' || (p.o.tPe >= 0 && p.conic.t + p.o.tPe <= p.end)) ??
    (goal.body === c.body ? null : there[0]) ??
    null;
  if (patch) return { patch, miss: 0, all };
  if (goal.body === c.body) {
    // Never comes back: grade by how badly the last leg goes wrong so a search has a slope to follow.
    const last = all[all.length - 1],
      b = sys.bodies[last.conic.body];
    return {
      patch: null,
      miss:
        last.conic.body === goal.body
          ? Math.max(0, last.o.ecc) * sys.bodies[goal.body].radius
          : (b.id === sys.star ? 1e9 : 1e8) + Math.max(0, b.radius - last.o.pe),
      all,
    };
  }
  const parent = sys.bodies[goal.body].parent,
    leg = after.filter((p) => p.conic.body === parent).pop();
  if (!leg) return { patch: null, miss: Infinity, all };
  const mu = sys.bodies[parent!].mu,
    tb = sys.bodies[goal.body].orbit!,
    span = Number.isFinite(leg.end)
      ? leg.end - leg.conic.t
      : Number.isFinite(leg.o.period)
        ? leg.o.period
        : 2 * Math.PI * Math.sqrt(tb.sma ** 3 / mu);
  let miss = Infinity,
    tm = 0;
  const gap = (t: number): number => len(sub(kepler(mu, leg.conic.r, leg.conic.v, t).r, elementsToState(mu, tb, leg.conic.t + t).r));
  for (let i = 0; i <= 240; i++) {
    const d = gap((span * i) / 240);
    if (d < miss) {
      miss = d;
      tm = (span * i) / 240;
    }
  }
  let lo = Math.max(0, tm - span / 240),
    hi = Math.min(span, tm + span / 240);
  for (let i = 0; i < 30; i++) {
    const a = lo + (hi - lo) / 3,
      b = hi - (hi - lo) / 3;
    if (gap(a) < gap(b)) hi = b;
    else lo = a;
  }
  return { patch: null, miss: gap((lo + hi) / 2), all };
}

export function optimise(
  u: Universe,
  c: Conic,
  before: Node[],
  start: Burn,
  goal: Goal,
  opts: {
    fixTime?: boolean;
    iters?: number;
    dvScale?: number;
    timeScale?: number;
    /** Weight on burn plus capture delta-v, per m/s. */ thrift?: number;
  } = {},
): { node: Burn; cost: number; patch: Patch | null; miss: number } {
  const g = u.sys.bodies[goal.body],
    R = g.radius,
    dv0 = Math.max(nodeDv(start), 1);
  const sd = opts.dvScale ?? Math.max(0.5, dv0 * 0.01),
    st = opts.fixTime ? 0 : (opts.timeScale ?? 20);
  const cost = (n: Burn): number => {
    if (n.ut < c.t + 5) return 1e9;
    const a = assess(u, c, before, n, goal);
    if (!a.patch) return 1000 + (Number.isFinite(a.miss) ? a.miss / g.soi : 1e6);
    let k = nodeDv(n) * 2e-5;
    const o = a.patch.o;
    if (opts.thrift) k += opts.thrift * (nodeDv(n) + 0.7 * (Math.sqrt(g.mu * (2 / o.pe - 1 / o.sma)) - Math.sqrt(g.mu / o.pe)));
    if (goal.periapsis !== undefined) k += Math.abs(o.pe - R - goal.periapsis) / R;
    if (goal.apoapsis !== undefined) k += Number.isFinite(o.ap) ? Math.abs(o.ap - R - goal.apoapsis) / (R + goal.apoapsis) : 50;
    if (goal.period !== undefined) k += Number.isFinite(o.period) ? Math.abs(o.period - goal.period) / goal.period : 50;
    if (goal.inclination !== undefined) k += Math.abs(o.inc / DEG - goal.inclination) / 90;
    return k;
  };
  const mk = (x: number[]): Burn => ({ ut: x[0], prograde: x[1], normal: x[2], radial: x[3] });
  let best = [start.ut, start.prograde, start.normal, start.radial],
    bf = cost(mk(best));
  if (bf > 0.5) {
    // Poor start: sample burns around it before descending.
    const base = [...best];
    for (const k of [2, 8, 25, 60])
      for (const [p, r] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
        [0.7, 0.7],
        [0.7, -0.7],
        [-0.7, 0.7],
        [-0.7, -0.7],
      ]) {
        const x = [base[0], base[1] + p * k * sd, base[2], base[3] + r * k * sd],
          f = cost(mk(x));
        if (f < bf) {
          best = x;
          bf = f;
        }
      }
  }
  // Nelder-Mead, restarted at shrinking scales.
  for (const s of [1, 0.25, 0.05]) {
    const dims = st ? [0, 1, 2, 3] : [1, 2, 3];
    let sim = [
      { x: best, f: bf },
      ...dims.map((d) => {
        const x = [...best];
        x[d] += (d ? sd : st) * s;
        return { x, f: cost(mk(x)) };
      }),
    ];
    for (let i = 0; i < (opts.iters ?? 70); i++) {
      sim.sort((a, b) => a.f - b.f);
      const w = sim[sim.length - 1],
        rest = sim.slice(0, -1),
        cen = w.x.map((_, d) => rest.reduce((q, p) => q + p.x[d], 0) / rest.length);
      const go = (k: number): { x: number[]; f: number } => {
        const x = cen.map((q, d) => q + k * (q - w.x[d]));
        return { x, f: cost(mk(x)) };
      };
      const r = go(1);
      if (r.f < sim[0].f) {
        const e = go(2);
        sim[sim.length - 1] = e.f < r.f ? e : r;
      } else if (r.f < sim[sim.length - 2].f) sim[sim.length - 1] = r;
      else {
        const k = go(-0.5);
        if (k.f < w.f) sim[sim.length - 1] = k;
        else
          sim = [
            sim[0],
            ...sim.slice(1).map((p) => {
              const x = p.x.map((q, d) => (q + sim[0].x[d]) / 2);
              return { x, f: cost(mk(x)) };
            }),
          ];
      }
      if (Math.abs(sim[0].f - sim[sim.length - 1].f) < 1e-7) break;
    }
    sim.sort((a, b) => a.f - b.f);
    if (sim[0].f < bf) {
      best = sim[0].x;
      bf = sim[0].f;
    }
  }
  const node = mk(best),
    a = assess(u, c, before, node, goal);
  return { node, cost: bf, patch: a.patch, miss: a.miss };
}

/** Meets the goal, then trades along the family of solutions for less total delta-v, then meets the goal exactly again. */
function polish(u: Universe, c: Conic, start: Burn, goal: Goal, timeScale: number, iters = 70): ReturnType<typeof optimise> {
  const first = optimise(u, c, [], start, goal, { timeScale, iters });
  if (!first.patch) return first;
  const total = (f: typeof first): number => {
    const o = f.patch!.o,
      m = u.sys.bodies[goal.body].mu;
    return nodeDv(f.node) + Math.sqrt(m * (2 / o.pe - 1 / o.sma)) - Math.sqrt(m / o.pe);
  };
  const lean = optimise(u, c, [], first.node, goal, { timeScale: timeScale * 4, dvScale: 12, iters: 110, thrift: 2e-3 }),
    last = optimise(u, c, [], lean.node, goal, { timeScale: timeScale / 4, dvScale: 1, iters });
  return last.patch && last.cost < first.cost + 0.01 && total(last) < total(first) ? last : first;
}

// ---- Transfers -----------------------------------------------------------

export interface TransferPlan {
  kind: string;
  node: Burn;
  dv: number;
  departs: number;
  arrives: number;
  captureDv?: number;
  vInf?: number;
  predicted: { periapsis: number; inclination: number } | null;
  faster?: { departs: number; tof: number; ejectDv: number; captureDv: number } | null;
  alternatives?: { departs: number; tof: number; ejectDv: number; captureDv: number }[];
  note?: string;
}

/** Velocity at r on the hyperbola whose outgoing excess velocity is vinf. */
function departVelocity(mu: number, r: V3, vinf: V3): V3 {
  const s = len(vinf),
    S = scale(vinf, 1 / s),
    rm = len(r),
    R = scale(r, 1 / rm),
    k = Math.sqrt(1 + (4 * mu) / (rm * s * s * (1 + Math.max(-0.99999, dot(R, S)))));
  return add(scale(S, (s * (k + 1)) / 2), scale(R, (s * (k - 1)) / 2));
}

export function planTransfer(
  u: Universe,
  v: Vessel,
  target: string,
  periapsis: number,
  opts: { after?: number; maxWait?: number; before?: number } = {},
): TransferPlan | string {
  const sys = u.sys,
    from = sys.bodies[v.body],
    to = sys.bodies[target],
    c = conicOf(u, v),
    o = orbitInfo(from.mu, v.r, v.v, u.ut);
  if (!to) return `Unknown body '${target}'.`;
  if (to.id === from.id) return `Already in the sphere of influence of ${to.name}. Use plan_maneuver to change this orbit.`;
  const floor = from.radius + (from.atm?.height ?? from.relief),
    t0 = Math.max(u.ut + 60, opts.after ?? 0);
  if (from.parent === to.id) return returnHome(u, v, c, periapsis, t0);
  if (to.parent !== from.id && to.parent !== from.parent)
    return `${to.name} orbits ${sys.bodies[to.parent ?? sys.star].name}; from ${from.name} first transfer to ${to.parent && sys.bodies[to.parent].parent === from.parent ? sys.bodies[to.parent].name : sys.bodies[from.parent!].name}.`;
  if (!Number.isFinite(o.period)) return 'Current trajectory is not a closed orbit; capture first, or refine a node with optimize_node.';

  if (to.parent === from.id) {
    // Child of the current primary: Lambert grid over departure and flight time.
    const mu = from.mu,
      e = to.orbit!,
      r1 = o.sma,
      hoh = Math.PI * Math.sqrt(((r1 + e.sma) / 2) ** 3 / mu),
      tp = TAU * Math.sqrt(e.sma ** 3 / mu);
    const span = Math.min(
      opts.maxWait ?? Infinity,
      Math.max(o.period * 1.1, (1 / Math.abs(1 / o.period - 1 / tp)) * 1.1, e.inc > 0.02 ? tp * 0.55 : 0),
      300 * o.period,
    );
    let best: { t: number; f: number; c: number; dv: V3; r: V3; v: V3; cap: number } | null = null;
    const test = (t: number, f: number): void => {
      if (t < t0 || t + f > (opts.before ?? Infinity)) return;
      const a = kepler(mu, v.r, v.v, t - u.ut),
        m = elementsToState(mu, e, t + f),
        l = lambert(mu, a.r, m.r, f, o.h);
      if (!l) return;
      const dv = sub(l.v1, a.v),
        vi = len(sub(l.v2, m.v)),
        rp = to.radius + periapsis,
        cap = Math.sqrt(vi * vi + (2 * to.mu) / rp) - Math.sqrt(to.mu / rp),
        k = len(dv) + 0.6 * cap + (t - t0) * 1e-5;
      if (best && k >= best.c) return;
      // Missing the encounter must not end in the primary.
      if (orbitInfo(mu, a.r, l.v1).pe < Math.min(floor, o.pe * 0.99)) return;
      best = { t, f, c: k, dv, r: a.r, v: a.v, cap };
    };
    const step = Math.max(o.period / 60, span / 6000);
    for (let t = t0; t < t0 + span; t += step)
      for (const k of [...(opts.before ? [0.3, 0.38, 0.46, 0.54] : []), 0.62, 0.72, 0.82, 0.9, 0.96, 1.0, 1.05, 1.15]) test(t, hoh * k);
    if (!best)
      return opts.before
        ? planTransfer(u, v, target, periapsis, { ...opts, before: undefined })
        : 'No transfer found in the search window; try a later start (after).';
    for (let s = 1, i = 0; i < 7; i++, s *= 0.5) {
      const { t, f } = best as { t: number; f: number };
      for (const a of [-0.6, 0, 0.6]) for (const q of [-0.05, 0, 0.05]) test(t + a * s * step, f + q * s * hoh);
    }
    const w = best as { t: number; f: number; dv: V3; r: V3; v: V3; cap: number };
    const fit = polish(u, c, toNode(w.t, w.r, w.v, w.dv), { body: to.id, periapsis }, o.period / 400);
    return {
      kind: 'transfer',
      node: fit.node,
      dv: nodeDv(fit.node),
      departs: fit.node.ut,
      arrives: fit.patch?.conic.t ?? w.t + w.f,
      captureDv: fit.patch ? Math.sqrt(to.mu * (2 / fit.patch.o.pe - 1 / fit.patch.o.sma)) - Math.sqrt(to.mu / fit.patch.o.pe) : w.cap,
      predicted: fit.patch && { periapsis: fit.patch.o.pe - to.radius, inclination: fit.patch.o.inc / DEG },
    };
  }

  // Sibling body: search departure and arrival dates in the parent frame.
  const parent = sys.bodies[from.parent!],
    mu = parent.mu,
    ea = from.orbit!,
    eb = to.orbit!,
    pa = TAU * Math.sqrt(ea.sma ** 3 / mu),
    pb = TAU * Math.sqrt(eb.sma ** 3 / mu);
  const syn = 1 / Math.abs(1 / pa - 1 / pb),
    hoh = Math.PI * Math.sqrt(((ea.sma + eb.sma) / 2) ** 3 / mu),
    span = Math.min(opts.maxWait ?? Infinity, syn * 1.05);
  const rPark = o.sma,
    plane = norm(o.h),
    vPark = Math.sqrt(from.mu / rPark),
    rp = to.radius + periapsis;
  type Opt = { t: number; f: number; c: number; vi: V3; ej: number; cap: number; va: number };
  const evalOpt = (t: number, f: number): Opt | null => {
    if (t < t0 || t + f > (opts.before ?? Infinity)) return null;
    const a = elementsToState(mu, ea, t),
      b = elementsToState(mu, eb, t + f),
      l = lambert(mu, a.r, b.r, f);
    if (!l) return null;
    const vi = sub(l.v1, a.v),
      va = len(sub(l.v2, b.v)),
      vh = Math.sqrt(dot(vi, vi) + (2 * from.mu) / rPark),
      // Departing out of the parking plane by angle d costs a plane change combined with the ejection.
      sinD = dot(vi, plane) / len(vi),
      ej = Math.sqrt(vh * vh + vPark * vPark - 2 * vh * vPark * Math.sqrt(1 - sinD * sinD)),
      cap = Math.sqrt(va * va + (2 * to.mu) / rp) - Math.sqrt((2 * to.mu) / rp);
    return { t, f, c: ej + (to.atm ? 0.3 : 0.9) * cap, vi, ej, cap, va };
  };
  const row: Opt[] = [];
  for (let i = 0; i < 120; i++) {
    let r: Opt | null = null;
    for (let k = 0.45; k < 1.7; k += 0.045) {
      const x = evalOpt(t0 + (span * i) / 120, hoh * k);
      if (x && (!r || x.c < r.c)) r = x;
    }
    if (r) row.push(r);
  }
  if (!row.length)
    return opts.before ? planTransfer(u, v, target, periapsis, { ...opts, before: undefined }) : 'No transfer found in the search window.';
  const quick = (w: Opt): Opt | null => {
    let r: Opt | null = null;
    for (let i = -4; i <= 4; i++)
      for (let k = 0.4; k < 0.9; k += 0.03) {
        const x = evalOpt(w.t + (i * span) / 240, hoh * k);
        if (x && x.f < w.f * 0.8 && (!r || x.c < r.c)) r = x;
      }
    return r;
  };
  const minima = row
    .filter((r, i) => (i === 0 || row[i - 1].c >= r.c) && (i === row.length - 1 || row[i + 1].c >= r.c))
    .sort((a, b) => a.c - b.c)
    .slice(0, 4);
  let w = minima[0];
  for (let s = 1, i = 0; i < 9; i++, s *= 0.5)
    for (const a of [-1, 0, 1])
      for (const q of [-1, 0, 1]) {
        const x = evalOpt(w.t + (a * s * span) / 120, w.f + q * s * hoh * 0.045);
        if (x && x.c < w.c) w = x;
      }
  let node: Burn | null = null;
  for (let i = 0; i < 400; i++) {
    const t = Math.max(t0, w.t - o.period / 2) + (o.period * i) / 400,
      s = kepler(from.mu, v.r, v.v, t - u.ut),
      vd = departVelocity(from.mu, s.r, w.vi);
    if (dot(s.r, vd) < 0 && orbitInfo(from.mu, s.r, vd).pe < floor) continue;
    const n = toNode(t, s.r, s.v, sub(vd, s.v));
    if (!node || nodeDv(n) < nodeDv(node)) node = n;
  }
  if (!node) return 'No safe ejection found from this orbit.';
  const fit = polish(u, c, node, { body: to.id, periapsis }, o.period / 200, 60);
  return {
    kind: 'interplanetary',
    node: fit.node,
    dv: nodeDv(fit.node),
    departs: fit.node.ut,
    arrives: fit.patch?.conic.t ?? w.t + w.f,
    captureDv: w.cap,
    vInf: w.va,
    predicted: fit.patch && { periapsis: fit.patch.o.pe - to.radius, inclination: fit.patch.o.inc / DEG },
    alternatives: minima.map((m) => ({ departs: m.t, tof: m.f, ejectDv: m.ej, captureDv: m.cap })),
    faster: ((m) => (m ? { departs: m.t, tof: m.f, ejectDv: m.ej, captureDv: m.cap } : null))(quick(w)),
    note: `captureDv is to a loosely bound ellipse. ${fit.patch ? '' : `Predicted miss ${(fit.miss / 1000).toFixed(0)} km; correct mid-course with optimize_node. `}Long flights amplify burn errors: expect a small correction after leaving ${from.name}.`,
  };
}

function returnHome(u: Universe, v: Vessel, c: Conic, periapsis: number, t0: number): TransferPlan | string {
  const sys = u.sys,
    moon = sys.bodies[v.body],
    home = sys.bodies[moon.parent!],
    mu = moon.mu,
    o = orbitInfo(mu, v.r, v.v, u.ut);
  if (!Number.isFinite(o.period)) {
    const s = kepler(mu, v.r, v.v, t0 - u.ut),
      fit = optimise(u, c, [], { ut: t0, prograde: 0, normal: 0, radial: 0 }, { body: home.id, periapsis }, { dvScale: 20 });
    void s;
    return {
      kind: 'return',
      node: fit.node,
      dv: nodeDv(fit.node),
      departs: fit.node.ut,
      arrives: fit.patch?.conic.t ?? NaN,
      predicted: fit.patch && { periapsis: fit.patch.o.pe - home.radius, inclination: fit.patch.o.inc / DEG },
    };
  }
  const floor = moon.radius + moon.relief * 0.8,
    rp = home.radius + periapsis;
  let best: Burn | null = null;
  // Leave against the moon's motion so the exit orbit falls to the wanted periapsis.
  for (let i = 0; i < 360; i++) {
    const t = t0 + (o.period * i) / 360,
      m = bodyState(sys, moon.id, t),
      rm = len(m.r),
      hn = norm(cross(m.r, m.v)),
      along = norm(cross(hn, m.r));
    const vt = Math.sqrt((2 * home.mu * rp) / (rm * (rm + rp))),
      vi = sub(scale(along, vt), m.v),
      s = kepler(mu, v.r, v.v, t - u.ut),
      vd = departVelocity(mu, s.r, vi);
    if (dot(s.r, vd) < 0 && orbitInfo(mu, s.r, vd).pe < floor) continue;
    const n = toNode(t, s.r, s.v, sub(vd, s.v));
    if (!best || nodeDv(n) < nodeDv(best)) best = n;
  }
  if (!best) return 'No safe departure found.';
  let fit = optimise(u, c, [], best, { body: home.id, periapsis }, { timeScale: o.period / 200 });
  // Entering against the rotation is hotter: prefer a prograde arrival when it costs little.
  if (fit.patch && fit.patch.o.inc > Math.PI / 2) {
    const alt = optimise(
      u,
      c,
      [],
      best,
      { body: home.id, periapsis, inclination: moon.orbit!.inc / DEG },
      { timeScale: o.period / 200, iters: 110 },
    );
    if (
      alt.patch &&
      alt.patch.o.inc < Math.PI / 2 &&
      Math.abs(alt.patch.o.pe - home.radius - periapsis) < 5000 &&
      nodeDv(alt.node) < nodeDv(fit.node) * 1.15 + 10
    )
      fit = alt;
  }
  return {
    kind: 'return',
    node: fit.node,
    dv: nodeDv(fit.node),
    departs: fit.node.ut,
    arrives: fit.patch?.conic.t ?? NaN,
    predicted: fit.patch && { periapsis: fit.patch.o.pe - home.radius, inclination: fit.patch.o.inc / DEG },
  };
}

// ---- Orbit changes ---------------------------------------------------------

export type Maneuver = 'circularize' | 'set_apoapsis' | 'set_periapsis' | 'set_inclination' | 'match_plane' | 'set_period';
export function planManeuver(u: Universe, v: Vessel, c: Conic, kind: Maneuver, at: string, value?: number): Burn | string {
  const b = u.sys.bodies[c.body],
    o = orbitInfo(b.mu, c.r, c.v, c.t),
    R = b.radius;
  let dt: number | null = 30;
  if (at === 'apoapsis') {
    if (!Number.isFinite(o.tAp)) return 'This trajectory has no apoapsis; burn at periapsis.';
    dt = o.tAp;
  } else if (at === 'periapsis') dt = o.tPe;
  else if (at.startsWith('altitude:')) {
    const r = R + Number(at.slice(9));
    if (!Number.isFinite(r)) return `'${at}' is not a number.`;
    dt = [timeToRadius(o, r, true), timeToRadius(o, r, false)].filter((x) => x !== null).sort((a, z) => a! - z!)[0] ?? null;
  } else if (at.startsWith('ut:')) {
    dt = Number(at.slice(3)) - c.t;
    if (!(dt > 0 && dt < 3e9)) return `'${at}' is not a usable future time; now is ${c.t.toFixed(1)}.`;
  } else if (at !== 'now' && at !== 'node') return `Unknown burn point '${at}'. Use apoapsis, periapsis, now, altitude:<m> or ut:<s>.`;
  if (kind === 'set_inclination' || kind === 'match_plane') {
    let n: V3;
    if (kind === 'match_plane') {
      if (!v.target) return 'match_plane needs a target; set one with set_target.';
      const t = v.target.kind === 'body' ? bodyState(u.sys, v.target.id, c.t) : u.vessels.find((x) => x.id === v.target!.id)!;
      if (v.target.kind === 'body' ? u.sys.bodies[v.target.id].parent !== c.body : (t as Vessel).body !== c.body)
        return 'Target does not orbit the same body.';
      n = norm(cross(t.r, t.v));
    } else {
      if (value === undefined) return 'set_inclination needs value in degrees.';
      const lan = o.inc < 1e-4 ? Math.atan2(c.r[1], c.r[0]) : o.lan;
      n = [Math.sin(lan) * Math.sin(value * DEG), -Math.cos(lan) * Math.sin(value * DEG), Math.cos(value * DEG)];
    }
    const h = norm(o.h),
      line = cross(h, n);
    if (len(line) < 1e-5) return 'Planes already match.';
    const pick = [norm(line), scale(norm(line), -1)]
      .map((d) => {
        const e = norm(kepler(b.mu, c.r, c.v, 0).r),
          ang = mod(Math.atan2(dot(cross(e, d), h), dot(e, d)), TAU),
          t = timeToAnomaly(o, o.nu + ang);
        return t === null ? null : { t: t < 20 && Number.isFinite(o.period) ? t + o.period : t, r: len(kepler(b.mu, c.r, c.v, t).r) };
      })
      .filter((x) => x !== null)
      .sort((x, y) => (Math.abs(y.r / x.r - 1) > 0.05 ? y.r - x.r : x.t - y.t))[0];
    if (!pick) return 'This escape trajectory does not cross the target plane.';
    const s = kepler(b.mu, c.r, c.v, pick.t),
      up = norm(s.r),
      vr = dot(s.v, up),
      vh = len(sub(s.v, scale(up, vr))),
      want = add(scale(up, vr), scale(norm(cross(n, up)), vh));
    void angleBetween;
    return toNode(c.t + pick.t, s.r, s.v, sub(want, s.v));
  }
  if (dt === null || !Number.isFinite(dt)) return 'The orbit does not reach that point.';
  if (dt < 5) {
    if (Number.isFinite(o.period) && at !== 'now') dt += o.period;
    else if (dt < 0) return 'That point has already passed.';
  }
  const s = kepler(b.mu, c.r, c.v, dt),
    r = len(s.r),
    up = norm(s.r),
    horiz = norm(sub(s.v, scale(up, dot(s.v, up))));
  if (kind === 'circularize') return toNode(c.t + dt, s.r, s.v, sub(scale(horiz, Math.sqrt(b.mu / r)), s.v));
  if (value === undefined) return `${kind} needs a value.`;
  if (kind === 'set_period') {
    const a = Math.cbrt((b.mu * value * value) / (TAU * TAU)),
      e = 2 / r - 1 / a;
    if (e <= 0) return 'That period is not reachable from this point.';
    const vn = norm(s.v);
    return toNode(c.t + dt, s.r, s.v, sub(scale(vn, Math.sqrt(b.mu * e)), s.v));
  }
  let goal = R + value;
  if (goal <= 0) return 'Value is below the centre of the body.';
  // Solve for the prograde burn that gives the wanted apsis.
  const f = (dv: number): number => {
    const q = orbitInfo(b.mu, s.r, add(s.v, scale(norm(s.v), dv)));
    return kind === 'set_apoapsis' ? q.ap : q.pe;
  };
  // A value just past the burn point means: make this point the apsis.
  if (Math.abs(goal / r - 1) < 0.02 && (kind === 'set_apoapsis' ? goal < r : goal > r)) goal = r;
  // At a circular orbit the solution sits on a corner that bisection would run past.
  if (Math.abs(goal / r - 1) < 1e-6) return toNode(c.t + dt, s.r, s.v, sub(scale(horiz, Math.sqrt(b.mu / r)), s.v));
  if (kind === 'set_apoapsis' ? goal < r * 0.99999 : goal > r * 1.00001)
    return `${kind}: the burn point is at ${((r - R) / 1000).toFixed(1)} km, so ${(value / 1000).toFixed(1)} km is on the wrong side of it. Burn at the opposite apsis.`;
  let lo = -len(s.v) * 0.999,
    hi = Math.sqrt((2 * b.mu) / r) - len(s.v) - 1e-6;
  if (kind === 'set_periapsis') hi = Math.max(hi, 0) + len(s.v);
  for (let i = 0; i < 80; i++) {
    const m = (lo + hi) / 2;
    if (f(m) < goal) lo = m;
    else hi = m;
  }
  return { ut: c.t + dt, prograde: (lo + hi) / 2, normal: 0, radial: 0 };
}
export type { V3 };
