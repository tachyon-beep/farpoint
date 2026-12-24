import { type V3, add, cross, scale, sub, DEG } from './vec.ts';
import { PARTS, G0, type PartDef, type Resource } from './parts.ts';
import type { Universe, Craft, VPart, Vessel } from './types.ts';
import { engineEffect, grip } from './faults.ts';

/** An asteroid on its own: what it weighs shows only once something pushes it. */
export const natural = (v: Craft): boolean => v.parts.every((p) => p.def === 'rock');
export const def = (p: VPart): PartDef => PARTS[p.def];

/** Structure derived from the part list; rebuilt whenever `rev` changes. */
export interface Topo {
  rev: number;
  byId: Map<string, VPart>;
  kids: Map<string, VPart[]>;
  region: Map<string, number>;
  tanks: VPart[][];
  /** For each region, propellant regions in the order they are drained. */ sources: number[][];
  engines: VPart[];
  fins: { p: VPart; t: V3 }[];
  chutes: VPart[];
  /** Exposed end areas: a frontal area, k bluntness. */ tops: Cap[];
  bottoms: Cap[];
  side: number;
  sideM: V3;
  radialArea: number;
  wet: number;
  bottomZ: number;
  topZ: number;
  maxR: number;
}
interface Cap {
  p: VPart;
  a: number;
  blunt: number;
  z: number;
}

/** Keyed by the parts list, which is replaced whenever a state is restored. */
const cache = new WeakMap<VPart[], Topo>();
export function topo(c: Craft): Topo {
  const hit = cache.get(c.parts);
  if (hit && hit.rev === c.rev) return hit;
  const byId = new Map(c.parts.map((p) => [p.id, p])),
    kids = new Map<string, VPart[]>(c.parts.map((p) => [p.id, []]));
  for (const p of c.parts) if (p.parent) kids.get(p.parent)?.push(p);
  // Propellant regions: connected parts not separated by decouplers.
  const region = new Map<string, number>(),
    tanks: VPart[][] = [];
  for (const p of c.parts) {
    if (region.has(p.id) || def(p).decouple) continue;
    const id = tanks.length,
      list: VPart[] = [],
      stack = [p];
    region.set(p.id, id);
    while (stack.length) {
      const q = stack.pop()!;
      list.push(q);
      for (const n of [...kids.get(q.id)!, ...(q.parent ? [byId.get(q.parent)!] : [])])
        if (!region.has(n.id) && !def(n).decouple) {
          region.set(n.id, id);
          stack.push(n);
        }
    }
    tanks.push(list);
  }
  const feeds = tanks.map(() => new Set<number>());
  for (const [from, to] of c.fuelLines) {
    const a = region.get(from),
      b = region.get(to);
    if (a !== undefined && b !== undefined && a !== b) feeds[b].add(a);
  }
  const sources = tanks.map((_, i) => {
    const depth = new Map([[i, 0]]),
      queue = [i];
    while (queue.length) {
      const x = queue.shift()!;
      for (const f of feeds[x])
        if (!depth.has(f)) {
          depth.set(f, depth.get(x)! + 1);
          queue.push(f);
        }
    }
    return [...depth].sort((a, b) => b[1] - a[1]).map((e) => e[0]);
  });
  const t: Topo = {
    rev: c.rev,
    byId,
    kids,
    region,
    tanks,
    sources,
    engines: [],
    fins: [],
    chutes: [],
    tops: [],
    bottoms: [],
    side: 0,
    sideM: [0, 0, 0],
    radialArea: 0,
    wet: 0,
    bottomZ: Infinity,
    topZ: -Infinity,
    maxR: 0,
  };
  for (const p of c.parts) {
    const d = def(p),
      area = (Math.PI * d.d * d.d) / 4,
      half = d.h / 2;
    if (d.engine) t.engines.push(p);
    if (d.chute) t.chutes.push(p);
    if (d.fin) t.fins.push({ p, t: [-Math.sin(p.az), Math.cos(p.az), 0] });
    t.topZ = Math.max(t.topZ, p.pos[2] + half);
    const reach = d.leg && (p.dep || d.wheel) ? Math.max(half, d.leg.reach) : half;
    t.bottomZ = Math.min(t.bottomZ, p.pos[2] - (p.dir > 0 ? reach : half));
    t.maxR = Math.max(t.maxR, Math.hypot(p.pos[0], p.pos[1]) + d.d / 2);
    if (d.fin) continue;
    const s = d.d * d.h * (d.solar && p.dep ? 3 : 1);
    t.side += s;
    t.sideM = add(t.sideM, scale(p.pos, s));
    if (d.radial) {
      t.radialArea += d.d * d.d * 0.6 * (d.deploys && p.dep ? 3 : 1);
      continue;
    }
    t.wet += Math.PI * d.d * d.h;
    // An end is exposed where nothing of equal width touches it.
    let up = area,
      down = area;
    const touch = (n: VPart, side: number): void => {
      const w = (Math.PI * def(n).d ** 2) / 4;
      if (side > 0) up -= Math.min(w, area);
      else down -= Math.min(w, area);
    };
    if (p.parent && p.at !== 'side') {
      const par = byId.get(p.parent);
      if (par) touch(par, par.pos[2] > p.pos[2] ? 1 : -1);
    }
    for (const k of kids.get(p.id)!) if (k.at !== 'side') touch(k, k.pos[2] > p.pos[2] ? 1 : -1);
    const blunt = d.blunt ?? 1;
    if (up > 0.01) t.tops.push({ p, a: up, blunt: p.dir > 0 ? blunt : 1, z: p.pos[2] + half });
    if (down > 0.01) t.bottoms.push({ p, a: down, blunt: p.dir > 0 ? 1 : blunt, z: p.pos[2] - half });
  }
  // An end hidden closely behind something at least as wide sees neither wind nor heat.
  const stack = c.parts.filter((p) => !def(p).radial);
  const open = (k: Cap, side: 1 | -1): boolean =>
    !stack.some(
      (q) =>
        q !== k.p &&
        def(q).d >= def(k.p).d &&
        Math.hypot(q.pos[0] - k.p.pos[0], q.pos[1] - k.p.pos[1]) < 0.1 &&
        side * (q.pos[2] - k.p.pos[2]) > 0 &&
        Math.abs(q.pos[2] - k.z) - def(q).h / 2 < 1.2 * def(k.p).d,
    );
  t.tops = t.tops.filter((k) => open(k, 1));
  t.bottoms = t.bottoms.filter((k) => open(k, -1));
  cache.set(c.parts, t);
  return t;
}

const MASSLESS: Resource = 'ec';
export function partMass(p: VPart): number {
  let m = PARTS[p.def].mass + p.crew.length * 90;
  for (const k in p.res) if (k !== MASSLESS) m += p.res[k as Resource]!;
  return m;
}
export interface MassProps {
  m: number;
  com: V3;
  /** Principal moments: lateral, lateral, roll. */ I: V3;
}
export function massProps(c: Craft): MassProps {
  let m = 0,
    x = 0,
    y = 0,
    z = 0;
  const ms: number[] = [];
  for (const p of c.parts) {
    const k = partMass(p);
    ms.push(k);
    m += k;
    x += k * p.pos[0];
    y += k * p.pos[1];
    z += k * p.pos[2];
  }
  x /= m;
  y /= m;
  z /= m;
  let ix = 0,
    iy = 0,
    iz = 0;
  for (let i = 0; i < ms.length; i++) {
    const p = c.parts[i],
      d = PARTS[p.def],
      k = ms[i],
      dx = p.pos[0] - x,
      dy = p.pos[1] - y,
      dz = p.pos[2] - z,
      r2 = (d.d * d.d) / 4;
    const lat = (k * (3 * r2 + d.h * d.h)) / 12;
    ix += lat + k * (dy * dy + dz * dz);
    iy += lat + k * (dx * dx + dz * dz);
    iz += 0.5 * k * r2 + k * (dx * dx + dy * dy);
  }
  return { m, com: [x, y, z], I: [ix, iy, iz] };
}

export function total(c: Craft, r: Resource): number {
  let s = 0;
  for (const p of c.parts) s += p.res[r] ?? 0;
  return s;
}
export function capacity(c: Craft, r: Resource): number {
  let s = 0;
  for (const p of c.parts) s += p.cap[r] ?? 0;
  return s;
}
/** Takes up to `amount` from all parts evenly; returns the amount taken. Used for ec, mono and ore, which flow everywhere. */
export function draw(c: Craft, r: Resource, amount: number): number {
  if (amount <= 0) return 0;
  const have = total(c, r),
    take = Math.min(have, amount);
  if (have > 0) for (const p of c.parts) if (p.res[r]) p.res[r] = Math.max(0, p.res[r]! * (1 - take / have));
  return take;
}
export function store(c: Craft, r: Resource, amount: number): number {
  let room = 0;
  for (const p of c.parts) if (p.cap[r]) room += p.cap[r]! - (p.res[r] ?? 0);
  const put = Math.min(room, amount);
  if (room > 0) for (const p of c.parts) if (p.cap[r]) p.res[r] = (p.res[r] ?? 0) + ((p.cap[r]! - (p.res[r] ?? 0)) * put) / room;
  return put;
}

/** Tanks an engine drains now: the furthest upstream region that still holds its propellant. */
function supply(t: Topo, e: VPart, fuel: Resource): VPart[] {
  if (fuel === 'solid') return e.res.solid ? [e] : [];
  if (fuel === 'xenon') return t.tanks.flat().filter((p) => (p.res.xenon ?? 0) > 1e-9);
  const reg = t.region.get(e.id);
  if (reg === undefined) return [];
  for (const s of t.sources[reg]) {
    const list = t.tanks[s].filter((p) => (p.res[fuel] ?? 0) > 1e-9);
    if (list.length) return list;
  }
  return [];
}

export const ispAt = (d: PartDef, atm: number): number => Math.max(5, d.engine!.ispVac + (d.engine!.ispAsl - d.engine!.ispVac) * atm);

export interface Burn {
  e: VPart;
  d: PartDef;
  mdot: number;
  thrust: number;
  tanks: VPart[];
}
/** Engines that would produce thrust now. `atm` is ambient pressure in atmospheres. */
export function burns(c: Craft, throttle: number, atm: number): Burn[] {
  const t = topo(c),
    out: Burn[] = [];
  for (const e of t.engines) {
    if (!e.on || e.fault === 'shutdown' || e.fault === 'no ignitions left') continue;
    const d = def(e),
      en = d.engine!,
      level =
        (en.fuel === 'solid' ? 1 : throttle > 0 && c.strict ? Math.max(en.min ?? 0, throttle) : throttle) *
        e.limit *
        (e.gain ?? 1) *
        (e.fault === 'low thrust' ? 0.6 : 1);
    if (level <= 0) continue;
    const tanks = supply(t, e, en.fuel);
    if (!tanks.length) continue;
    const mdot = (en.thrust / (en.ispVac * G0)) * level,
      b: Burn = { e, d, mdot, thrust: mdot * ispAt(d, atm) * G0, tanks };
    if (e.ail) {
      const { push, flow } = engineEffect(e.ail);
      b.mdot *= flow;
      b.thrust *= push;
    }
    out.push(b);
  }
  return out;
}
/** Burns propellant for dt; returns the fraction of demand that was met. */
export function consume(b: Burn, dt: number): number {
  const fuel = b.d.engine!.fuel,
    need = b.mdot * dt;
  let have = 0;
  for (const p of b.tanks) have += p.res[fuel]!;
  if (have <= 0) return 0;
  const f = Math.min(1, need / have);
  for (const p of b.tanks) p.res[fuel]! *= 1 - f;
  if (f === 1) for (const p of b.tanks) p.res[fuel] = 0;
  return Math.min(1, have / need);
}

export function subtree(c: Craft, id: string): VPart[] {
  const t = topo(c),
    out: VPart[] = [],
    stack = [t.byId.get(id)!];
  while (stack.length) {
    const p = stack.pop()!;
    out.push(p);
    stack.push(...t.kids.get(p.id)!);
  }
  return out;
}

/** Parts lost when a decoupler fires. */
export function dropped(c: Craft, p: VPart): VPart[] {
  if (def(p).decouple === 'self') return subtree(c, p.id);
  // The decoupler leaves with whichever side does not hold the root.
  return subtree(c, p.id);
}

export interface StageReport {
  stage: number;
  parts: string[];
  massStart: number;
  massEnd: number;
  thrustVac: number;
  thrustAsl: number;
  twrAsl: number;
  twrVac: number;
  dvVac: number;
  dvAsl: number;
  burnTime: number;
  ispVac: number;
  propellant: number;
}
const cloneCraft = (c: Craft): Craft => ({
  parts: c.parts.map((p) => ({ ...p, res: { ...p.res } })),
  stages: c.stages.map((s) => [...s]),
  fuelLines: c.fuelLines,
  rev: 0,
  strict: c.strict,
});

/** Plays the staging sequence at full throttle and reports each stage. */
export function analyse(src: Craft, live = false): StageReport[] {
  const c = cloneCraft(src),
    out: StageReport[] = [];
  const burnDown = (n: number, ids: string[]): void => {
    const m0 = massProps(c).m;
    const rep: StageReport = {
      stage: n,
      parts: ids,
      massStart: m0,
      massEnd: m0,
      thrustVac: 0,
      thrustAsl: 0,
      twrAsl: 0,
      twrVac: 0,
      dvVac: 0,
      dvAsl: 0,
      burnTime: 0,
      ispVac: 0,
      propellant: 0,
    };
    let first = true;
    for (let guard = 0; guard < 200; guard++) {
      const bs = burns(c, 1, 0);
      if (!bs.length) break;
      // End the stage once every burning part about to be dropped is dry.
      if (c.stages.length) {
        const gone = new Set(
          c.stages[0].flatMap((id) => {
            const p = topo(c).byId.get(id);
            return p && def(p).decouple ? dropped(c, p).map((x) => x.id) : [];
          }),
        );
        const lit = topo(c).engines.filter((e) => e.on && gone.has(e.id));
        if (lit.length && !bs.some((b) => gone.has(b.e.id))) break;
        if (!lit.length && gone.size) {
          const tanks = [...gone].map((id) => topo(c).byId.get(id)!).filter((p) => p.cap.methalox);
          if (tanks.length && tanks.every((p) => (p.res.methalox ?? 0) < 1e-6) && c.fuelLines.length) break;
        }
      }
      const tv = bs.reduce((s, b) => s + b.thrust, 0),
        ta = bs.reduce((s, b) => s + b.mdot * ispAt(b.d, 1) * G0, 0),
        md = bs.reduce((s, b) => s + b.mdot, 0);
      if (first) {
        rep.thrustVac = tv;
        rep.thrustAsl = ta;
        rep.twrAsl = ta / (m0 * G0);
        rep.twrVac = tv / (m0 * G0);
        rep.ispVac = tv / (md * G0);
        first = false;
      }
      // Advance to the next tank running dry.
      const rate = new Map<VPart, number>();
      for (const b of bs) {
        const f = b.d.engine!.fuel,
          have = b.tanks.reduce((s, p) => s + p.res[f]!, 0);
        for (const p of b.tanks) rate.set(p, (rate.get(p) ?? 0) + (b.mdot * p.res[f]!) / have);
      }
      let dt = Infinity;
      for (const b of bs) {
        const f = b.d.engine!.fuel;
        for (const p of b.tanks) dt = Math.min(dt, p.res[f]! / rate.get(p)!);
      }
      const a = massProps(c).m;
      for (const b of bs) {
        const f = b.d.engine!.fuel;
        for (const p of b.tanks) {
          const r = rate.get(p);
          if (r === undefined) continue;
          p.res[f] = Math.max(0, p.res[f]! - r * dt);
          if (p.res[f]! < 1e-6) p.res[f] = 0;
          rate.delete(p);
        }
      }
      const z = massProps(c).m,
        lnr = Math.log(a / z);
      rep.dvVac += (tv / md) * lnr;
      rep.dvAsl += (ta / md) * lnr;
      rep.burnTime += dt;
      rep.massEnd = z;
    }
    rep.propellant = rep.massStart - rep.massEnd;
    out.push(rep);
  };
  if (live) burnDown(0, []);
  let n = live && 'stageNo' in src ? (src as Vessel).stageNo : 0;
  while (c.stages.length) {
    const ids = c.stages.shift()!;
    for (const id of ids) {
      const p = topo(c).byId.get(id);
      if (!p) continue;
      const d = def(p);
      if (d.engine) p.on = true;
      if (d.decouple) {
        const gone = new Set(dropped(c, p));
        c.parts = c.parts.filter((x) => !gone.has(x));
        c.rev++;
      }
    }
    burnDown(++n, ids);
  }
  return out;
}

/** Torque available in the vessel frame at full deflection: lateral and roll, by source. */
export function authority(
  v: Vessel,
  mp: MassProps,
  bs: Burn[],
  q: number,
  finGain: number,
): { wheel: number; gimbal: V3; fin: V3; rcs: V3 } {
  const t = topo(v),
    gimbal: V3 = [0, 0, 0],
    fin: V3 = [0, 0, 0],
    rcs: V3 = [0, 0, 0];
  let wheel = 0;
  const powered = total(v, 'ec') > 0.01,
    jets = v.rcs && total(v, 'mono') > 0;
  for (const p of v.parts) {
    const d = PARTS[p.def];
    if (d.torque && powered && !p.fault) wheel += p.ail ? d.torque * grip(p.ail) : d.torque;
    if (d.rcs && jets) {
      const k = Math.abs(p.pos[2] - mp.com[2]),
        rad = Math.hypot(p.pos[0] - mp.com[0], p.pos[1] - mp.com[1]);
      rcs[0] += d.rcs.thrust * Math.max(k, rad * 0.7);
      rcs[1] += d.rcs.thrust * Math.max(k, rad * 0.7);
      rcs[2] += d.rcs.thrust * rad;
    }
  }
  for (const b of bs) {
    const s = Math.sin(b.d.engine!.gimbal * DEG) * b.thrust,
      arm = Math.abs(b.e.pos[2] - mp.com[2]);
    gimbal[0] += s * arm;
    gimbal[1] += s * arm;
    gimbal[2] += s * Math.hypot(b.e.pos[0], b.e.pos[1]);
  }
  if (q > 0)
    for (const f of t.fins) {
      const d = def(f.p).fin!;
      if (!d.steer) continue;
      const s = q * d.area * finGain * 0.26,
        arm = Math.abs(f.p.pos[2] - mp.com[2]);
      fin[0] += s * arm * Math.abs(f.t[1]);
      fin[1] += s * arm * Math.abs(f.t[0]);
      fin[2] += s * Math.hypot(f.p.pos[0], f.p.pos[1]);
    }
  return { wheel, gimbal, fin, rcs };
}

/** Thrust along the nose; engines facing backwards after docking count against it. */
export const netThrust = (bs: Burn[]): number => bs.reduce((s, b) => s + b.thrust * b.e.dir, 0);
export const thrustTorque = (bs: Burn[], com: V3): V3 => {
  let q: V3 = [0, 0, 0];
  for (const b of bs) q = add(q, cross(sub(b.e.pos, com), [0, 0, b.thrust * b.e.dir]));
  return q;
};

/** Slope of normal force and its centre: positive margin (m) means the centre of pressure is behind the centre of mass. */
export function staticMargin(c: Craft): number {
  const t = topo(c),
    com = massProps(c).com[2];
  let n = 0,
    m = 0;
  for (const k of t.tops) {
    const s = 2 * k.a * (1 - k.blunt);
    n += s;
    m += s * k.z;
  }
  for (const f of t.fins) {
    const s = (def(f.p).fin!.area * FIN_SLOPE) / 2;
    n += s;
    m += s * f.p.pos[2];
  }
  // Cross-flow lift at a representative 5 degrees.
  const s = t.side * 1.1 * 0.087;
  n += s;
  m += (s * t.sideM[2]) / (t.side || 1);
  return n > 0 ? com - m / n : 0;
}
export const FIN_SLOPE = 3;
export const crewOf = (c: Craft): string[] => c.parts.flatMap((p) => p.crew);
export const seats = (c: Craft): number => c.parts.reduce((s, p) => s + (def(p).crew ?? 0), 0);
export const hasProbe = (c: Craft): boolean => c.parts.some((p) => def(p).probe);

/** Records that everyone aboard is at a place now. */
export function reach(u: Universe, v: Vessel, place: string): void {
  for (const p of v.parts)
    for (const n of p.crew) {
      const c = u.crew[n];
      if (c) (c.been ??= {})[place] = u.ut;
    }
}

/** Notes a first visit for the vessel and everything docked to it. Returns false when it had been there before. */
export function visit(v: Vessel, place: string): boolean {
  for (const m of Object.values(v.members ?? {})) if (!m.visited.includes(place)) m.visited.push(place);
  if (v.visited.includes(place)) return false;
  v.visited.push(place);
  return true;
}
