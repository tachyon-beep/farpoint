import { type V3, add, cross, dot, len, norm, qaxis, qconj, qmul, qnorm, qrot, scale, sub } from './vec.ts';
import { surfaceHeight, surfaceNormal, terrain, toFixed, toInertial } from './bodies.ts';
import type { Member, Universe, Vessel, VPart, Craft } from './types.ts';
import { visit, reach, crewOf, def, dropped, hasProbe, massProps, subtree, topo } from './vessel.ts';
import { airspeed, bodyOf, noseOf, portPose, portSide } from './telemetry.ts';
import type { Sim } from './sim.ts';

export function newVessel(u: Universe, craft: Craft, name: string, kind: Vessel['kind'], body: string, id?: string): Vessel {
  const own = id ?? `v${u.nextId++}`;
  for (const p of craft.parts) {
    p.own ??= own;
    p.was ??= p.id;
  }
  return {
    ...craft,
    id: own,
    name,
    kind,
    body,
    r: [0, 0, 0],
    v: [0, 0, 0],
    q: [0, 0, 0, 1],
    w: [0, 0, 0],
    ground: null,
    throttle: 0,
    att: null,
    settled: true,
    rcs: false,
    push: null,
    target: null,
    nodes: [],
    ap: null,
    prog: null,
    launched: null,
    stageNo: 0,
    launchMass: 0,
    cost: 0,
    strict: u.realism.engines,
    link: { ok: true, via: 'direct', rate: 2 },
    dead: false,
    drive: null,
    stats: { dv: 0, maxQ: 0, maxG: 0, maxAlt: 0, maxTemp: 290 },
    visited: [body],
  };
}

const flipX = [1, 0, 0] as V3;
function flipParts(parts: VPart[]): void {
  for (const p of parts) {
    p.pos = [p.pos[0], -p.pos[1], -p.pos[2]];
    p.dir = -p.dir as 1 | -1;
    p.az = -p.az;
  }
}
/** Keeps the controlling part's nose along +Z after separation. */
function normalise(v: Vessel): void {
  const c = v.parts.find((p) => p.crew.length) ?? v.parts.find((p) => def(p).crew || def(p).probe);
  if (!c || c.dir > 0) return;
  flipParts(v.parts);
  v.rev++;
  v.q = qnorm(qmul(v.q, qaxis(flipX, Math.PI)));
  v.w = [v.w[0], -v.w[1], -v.w[2]];
}

const rank = (l: VPart[]): number => {
  const c: Craft = { parts: l, stages: [], fuelLines: [], rev: 0 };
  return (crewOf(c).length ? 4 : l.some((p) => def(p).crew) ? 2 : hasProbe(c) ? 3 : 0) + (l.some((p) => !p.parent) ? 0.5 : 0);
};

/** Splits a vessel into the given groups. The group with the best command part keeps the identity. Returns the new vessels. */
function regroup(sim: Sim, v: Vessel, groups: VPart[][], kick: number): Vessel[] {
  const u = sim.u,
    com0 = massProps(v).com,
    up = norm(v.r);
  groups.sort((a, b) => rank(b) - rank(a) || b.length - a.length);
  const lead = v.id,
    members = v.members && membersOf(v);
  const stages = v.stages,
    lines = v.fuelLines,
    out: Vessel[] = [];
  const own = (g: VPart[]): Craft => {
    const ids = new Set(g.map((p) => p.id));
    for (const p of g)
      if (p.parent && !ids.has(p.parent)) {
        p.parent = null;
        p.at = 'root';
      }
    return {
      parts: g,
      stages: stages.map((s) => s.filter((i) => ids.has(i))).filter((s) => s.length),
      fuelLines: lines.filter(([a, b]) => ids.has(a) && ids.has(b)),
      rev: v.rev + 1,
    };
  };
  const crafts = groups.map(own),
    mps = crafts.map(massProps),
    r0 = v.r,
    v0 = v.v,
    w0 = v.w,
    q0 = v.q,
    M = mps.reduce((s, m) => s + m.m, 0);
  crafts.forEach((c, i) => {
    const off = sub(mps[i].com, com0),
      rOff = qrot(q0, off),
      spinV = qrot(q0, cross(w0, off));
    const dirL = len(off) > 1e-6 ? norm(off) : ([0, 0, 1] as V3),
      dv = scale(qrot(q0, dirL), kick * (1 - mps[i].m / M));
    const controllable = c.parts.some((p) => def(p).probe || def(p).crew);
    const target = i === 0 ? v : newVessel(u, c, '', 'debris', v.body, controllable ? undefined : `d${u.nextDebris++}`);
    if (i === 0) Object.assign(v, c);
    else {
      target.kind = controllable ? 'craft' : c.parts.some((p) => def(p).rock) ? 'rock' : 'debris';
      target.strict = v.strict;
      const n = u.vessels.filter((x) => x.name.startsWith(v.name)).length;
      target.name = controllable ? `${v.name} ${String.fromCharCode(65 + (n % 26))}` : `${v.name} debris`;
      target.launched = v.launched;
      target.visited = [...v.visited];
      target.link = { ...v.link };
      target.throttle = 0;
      target.q = [...q0];
      target.w = [...w0];
    }
    target.r = add(r0, rOff);
    target.v = add(add(v0, spinV), v.ground ? [0, 0, 0] : dv);
    if (v.ground && i > 0) target.ground = { ...v.ground, rad: v.ground.rad + dot(rOff, up) };
    if (i > 0) {
      normalise(target);
      out.push(target);
    }
  });
  if (v.ground) v.ground = { ...v.ground, rad: v.ground.rad + dot(qrot(q0, sub(mps[0].com, com0)), up) };
  normalise(v);
  v.settled = false;
  sim.touch(v);
  if (members) identify(sim, [v, ...out], lead, members);
  else for (const n of out) for (const p of n.parts) p.own = n.id;
  const airborne = len(r0) - bodyOf(u, v).radius < (bodyOf(u, v).atm?.height ?? 0);
  for (const n of out) {
    // Wreckage in air or on the ground plays no further part.
    if (n.kind === 'debris' && (airborne || v.ground)) continue;
    u.vessels.push(n);
    for (const p of n.parts) for (const c of p.crew) if (u.crew[c]) u.crew[c].vessel = n.id;
    if (n.kind === 'craft') {
      const list = (x: Vessel): string =>
        x.parts
          .slice(0, 5)
          .map((p) => p.id)
          .join(', ') + (x.parts.length > 5 ? `, +${x.parts.length - 5} more` : '');
      sim.event(n, 'separated', `${n.name} (${n.id}: ${list(n)}) is now a separate vessel; ${v.id} keeps ${list(v)}.`);
    }
  }
  const junk = u.vessels.filter((x) => x.kind === 'debris');
  if (junk.length > 25) sim.remove(junk[0]);
  return out;
}

/** Fires a decoupler, fairing or undocks. */
export function separate(sim: Sim, v: Vessel, p: VPart): void {
  if (!p.parent) return;
  const gone = new Set(dropped(v, p)),
    rest = v.parts.filter((x) => !gone.has(x)),
    below = topo(v).kids.get(p.id)!;
  // A payload that can fly on sheds the spent decoupler.
  if (below.length === 1 && [...gone].some((x) => def(x).probe || def(x).crew)) gone.delete(p);
  regroup(sim, v, [rest, [...gone]], def(p).decouple === 'radial' ? 4 : 1);
}

export function fireStage(sim: Sim, v: Vessel): string {
  const ids = v.stages.shift();
  if (!ids) return 'No stages left.';
  v.stageNo++;
  const did: string[] = [],
    parts = ids.map((id) => topo(v).byId.get(id)).filter((p) => p !== undefined);
  // Ignite first: a decoupler in the same stage may carry the engine away.
  for (const p of parts) {
    const d = def(p);
    if (d.engine) {
      p.on = true;
      did.push(`ignite ${p.id}`);
    }
    if (d.chute && p.dep === 0) {
      p.used = true;
      did.push(`arm ${p.id}`);
    }
  }
  for (const p of parts)
    if (def(p).decouple && v.parts.includes(p)) {
      separate(sim, v, p);
      did.push(`separate ${p.id}`);
    }
  if (v.launched === null) {
    v.launched = sim.u.ut;
    sim.u.launches++;
  }
  sim.touch(v);
  const msg = `Stage ${v.stageNo}: ${did.join(', ') || 'nothing to do'}.`;
  sim.event(v, 'staging', msg);
  return msg;
}

/** Removes parts, loses their crew, and breaks the vessel where they were load-bearing. */
export function destroy(sim: Sim, v: Vessel, ids: string[], why: string): void {
  const dead = new Set(ids),
    u = sim.u;
  for (const p of v.parts)
    if (dead.has(p.id))
      for (const c of p.crew) {
        u.crew[c] = { ...u.crew[c], status: 'lost' };
        sim.event(v, 'crew_lost', `${c} was lost.`, true);
      }
  const rest = v.parts.filter((p) => !dead.has(p.id));
  for (const p of rest) if (p.dock && dead.has(p.dock.other)) delete p.dock;
  const label = ids.length > 6 ? `${ids.slice(0, 6).join(', ')} and ${ids.length - 6} more` : ids.join(', ');
  sim.event(v, 'part_destroyed', `Destroyed: ${label}. Cause: ${why}`, true);
  if (!rest.length) {
    sim.event(v, 'vessel_lost', `${v.name} was destroyed. ${why}`, true);
    sim.remove(v);
    return;
  }
  const seen = new Set<string>(),
    groups: VPart[][] = [],
    by = new Map(rest.map((p) => [p.id, p]));
  for (const p of rest) {
    if (seen.has(p.id)) continue;
    const g: VPart[] = [],
      st = [p];
    seen.add(p.id);
    while (st.length) {
      const q = st.pop()!;
      g.push(q);
      for (const n of rest)
        if (!seen.has(n.id) && (n.parent === q.id || q.parent === n.id)) {
          seen.add(n.id);
          st.push(n);
        }
    }
    groups.push(g);
  }
  for (const p of rest)
    if (p.parent && !by.has(p.parent)) {
      p.parent = null;
      p.at = 'root';
    }
  v.stages = v.stages.map((s) => s.filter((i) => by.has(i))).filter((s) => s.length);
  v.parts = rest;
  v.rev++;
  regroup(sim, v, groups, 1);
  if (!v.parts.some((p) => def(p).crew || def(p).probe)) {
    const rock = v.parts.find((p) => def(p).rock);
    v.kind = rock ? 'rock' : 'debris';
    v.ap = null;
    v.prog = null;
    v.att = null;
    v.throttle = 0;
    sim.event(v, 'vessel_lost', `${v.name} lost its command part. ${why}`, true);
    if (rock) {
      sim.touch(v);
      if (rock.tag && !sim.find(rock.tag)) {
        v.id = rock.tag;
        v.name = rock.tag[0].toUpperCase() + rock.tag.slice(1);
      }
      sim.touch(v);
    } else if (v.ground || len(v.r) < bodyOf(u, v).radius + (bodyOf(u, v).atm?.height ?? 0)) sim.remove(v);
  }
}

/** Resolves a touchdown: rest, tip over or crumple. */
export function contact(sim: Sim, v: Vessel): void {
  const u = sim.u,
    b = bodyOf(u, v),
    up = norm(v.r),
    s = airspeed(u, v),
    dir = norm(toFixed(b, v.r, u.ut)),
    water = b.ocean && terrain(b, dir) < 0;
  const hs = Math.sqrt(Math.max(0, dot(s, s) - dot(s, up) ** 2)),
    v0 = Math.max(-dot(s, up), water ? 0 : -dot(s, toInertial(b, surfaceNormal(b, dir), u.ut)));
  if (v.parts.some((p) => def(p).rock)) {
    sim.meteor(v);
    return;
  }
  let vs = v0;
  const why = (tol: number, what: string): string =>
    `hit ${water ? 'water' : 'ground'} at ${v0.toFixed(1)} m/s vertical, ${hs.toFixed(1)} m/s horizontal (${what} survives ${tol} m/s)`;
  for (let i = 0; i < 40; i++) {
    const mp = massProps(v),
      nose = noseOf(v),
      c = dot(nose, up);
    const low = v.parts.map((p) => {
      const d = def(p),
        leg = d.leg && (p.dep || d.wheel) && c > 0.7 && p.dir > 0 ? d.leg : null;
      const half = leg ? Math.max(d.h / 2, leg.reach) : d.h / 2;
      return {
        p,
        leg,
        z: dot(qrot(v.q, sub(p.pos, mp.com)), up) - half * Math.abs(c) - (leg ? 0 : (d.d / 2) * Math.sqrt(Math.max(0, 1 - c * c))),
      };
    });
    const z = Math.min(...low.map((l) => l.z)),
      touch = low.filter((l) => l.z < z + 0.25),
      legs = touch.filter((l) => l.leg);
    const weakest = touch.reduce((a, l) => (def(l.p).crash < def(a.p).crash ? l : a)),
      tol = (legs.length >= 3 ? Math.min(...legs.map((l) => l.leg!.speed)) : def(weakest.p).crash) * (water ? 1.3 : 1);
    if (vs > tol || hs > tol * 4) {
      const all = vs > tol * 6 || hs > 120;
      destroy(
        sim,
        v,
        (all ? v.parts : touch.map((l) => l.p)).map((p) => p.id),
        why(+tol.toFixed(1), legs.length >= 3 ? 'landing gear' : weakest.p.id),
      );
      if (!u.vessels.includes(v)) return;
      vs *= 0.72;
      continue;
    }
    const g = b.mu / dot(v.r, v.r),
      h = -z,
      foot =
        legs.length >= 3
          ? Math.min(...legs.map((l) => Math.hypot(l.p.pos[0], l.p.pos[1]) + 0.35 * l.leg!.reach)) * 0.8
          : Math.max(...touch.map((l) => Math.hypot(l.p.pos[0], l.p.pos[1]) + def(l.p).d / 2));
    const lean = Math.acos(Math.min(1, Math.abs(c) > 1 ? 1 : c)),
      normal = water ? up : toInertial(b, surfaceNormal(b, dir), u.ut),
      hill = Math.acos(Math.min(1, dot(normal, up))),
      limit = Math.atan2(foot, h);
    const tipped = !water && (Math.max(lean, hill) > limit || (hs * hs) / 2 > g * (Math.hypot(foot, h) - h) + 0.5);
    const cause =
      lean > limit
        ? `tilt of ${(lean * 57.3).toFixed(0)} deg`
        : hill > limit
          ? `${(hill * 57.3).toFixed(0)} deg slope`
          : `${hs.toFixed(1)} m/s sideways drift`;
    const nose1: V3 = tipped ? norm(cross(up, len(cross(nose, up)) > 1e-3 ? cross(nose, up) : [0, 0, 1])) : normal;
    const turn = cross(nose, nose1),
      k = len(turn),
      ang = Math.atan2(k, dot(nose, nose1));
    const q = k > 1e-9 ? qnorm(qmul(qaxis(scale(turn, 1 / k), ang), v.q)) : v.q;
    const height = tipped ? topo(v).maxR : mp.com[2] - topo(v).bottomZ;
    const rot = qconj(qaxis([0, 0, 1], sim.angle(b)));
    v.ground = { dir, rad: b.radius + surfaceHeight(b, dir) + height, q: qnorm(qmul(rot, q)), splash: water, tipped };
    // Two vessels cannot stand in the same place.
    const under = u.vessels.find(
      (o) =>
        o !== v &&
        o.kind === 'craft' &&
        o.body === v.body &&
        o.ground &&
        len(sub(scale(o.ground.dir, v.ground!.rad), scale(dir, v.ground!.rad))) < topo(o).maxR + topo(v).maxR,
    );
    if (under) {
      for (const [x, y] of [
        [v, under],
        [under, v],
      ] as const)
        destroy(
          sim,
          x,
          x.parts.map((p) => p.id),
          x === v ? `came down on ${y.name}` : `${y.name} came down on it`,
        );
      return;
    }
    v.w = [0, 0, 0];
    v.throttle = 0;
    v.push = null;
    v.settled = true;
    if (v.ap) {
      v.ap = null;
    }
    visit(v, b.id + ':landed');
    reach(u, v, b.id + ':landed');
    sim.touch(v);
    sim.pin(v);
    const at = sim.where(v);
    sim.event(
      v,
      water ? 'splashdown' : 'landed',
      `${v.name} ${water ? 'splashed down' : tipped ? 'landed but TIPPED OVER (' + cause + ')' : 'landed'} on ${b.name} at ${at.lat.toFixed(3)}, ${at.lon.toFixed(3)} (${at.biome}), touchdown ${v0.toFixed(1)} m/s vertical, ${hs.toFixed(1)} m/s horizontal${v.stats.maxG > 3 ? `, peak load this flight ${v.stats.maxG.toFixed(1)} g` : ''}.${b.id === u.sys.home ? ' Use recover_vessel to bring it home.' : ''}`,
      true,
    );
    return;
  }
}

const ref = (p: VPart): string => `${p.own}|${p.was}`;
/** Records of all vessels in an assembly, with the leading one brought up to date. */
function membersOf(v: Vessel): Record<string, Member> {
  const name = new Map(v.parts.map((p) => [p.id, ref(p)])),
    known = (l: string[]): string[] => l.flatMap((id) => name.get(id) ?? []);
  return {
    ...v.members,
    [v.id]: {
      name: v.name,
      launched: v.launched,
      visited: [...v.visited],
      stages: v.stages.map(known),
      fuelLines: v.fuelLines.map((l) => known(l) as [string, string]).filter((l) => l.length === 2),
    },
  };
}
/** Gives part ids that are unique in the vessel, preferring the names of the leading vessel's own parts. */
function rename(parts: VPart[], first: string, taken = new Set<string>()): Map<string, string> {
  const to = new Map<string, string>();
  for (const p of [...parts].sort((a, b) => Number(b.own === first) - Number(a.own === first))) {
    let id = taken.has(p.was!) ? `${p.own}:${p.was}` : p.was!;
    while (taken.has(id)) id += "'";
    taken.add(id);
    to.set(p.id, id);
  }
  for (const p of parts) {
    if (p.parent) p.parent = to.get(p.parent) ?? p.parent;
    if (p.dock) p.dock.other = to.get(p.dock.other) ?? p.dock.other;
  }
  for (const p of parts) p.id = to.get(p.id)!;
  return to;
}
/** After an assembly came apart, returns to each piece the identity of the vessel its parts belong to. */
function identify(sim: Sim, pieces: Vessel[], lead: string, members: Record<string, Member>): void {
  const u = sim.u,
    free = new Set(Object.keys(members));
  // The leading vessel's identity goes to the best piece that still holds parts of it.
  const heir = pieces.find((x) => x.parts.some((p) => p.own === lead));
  for (const x of pieces) {
    const weight = new Map<string, number>();
    for (const p of x.parts) weight.set(p.own!, (weight.get(p.own!) ?? 0) + def(p).mass);
    const mine = [...weight].filter(([id]) => free.has(id) && (id !== lead || x === heir)).sort((a, b) => b[1] - a[1]),
      id = x === heir ? lead : mine[0]?.[0];
    sim.touch(x);
    if (id === undefined) {
      // A fragment without any vessel's identity is a vessel of its own.
      for (const p of x.parts) p.own = x.id;
    } else {
      const m = members[id];
      Object.assign(x, { id, name: m.name, launched: m.launched, visited: [...m.visited] });
      for (const p of x.parts) if (!free.has(p.own!) || (p.own === lead && x !== heir)) p.own = id;
    }
    const inside = new Set(x.parts.map((p) => p.own!));
    x.members = inside.size > 1 ? Object.fromEntries([...inside].filter((k) => members[k]).map((k) => [k, members[k]])) : undefined;
    if (!x.members) delete x.members;
    rename(x.parts, x.id);
    if (id !== undefined) {
      const at = new Map(x.parts.map((p) => [ref(p), p.id])),
        here = (l: string[]): string[] => l.flatMap((k) => at.get(k) ?? []);
      x.stages = members[id].stages.map(here).filter((l) => l.length);
      x.fuelLines = [...inside]
        .flatMap((k) => members[k]?.fuelLines ?? [])
        .map((l) => here(l) as [string, string])
        .filter((l) => l.length === 2);
    }
    x.rev++;
    for (const k of inside) free.delete(k);
    for (const p of x.parts) for (const c of p.crew) if (u.crew[c]) u.crew[c].vessel = x.id;
    sim.touch(x);
  }
}

/** Merges vessel b into a at the given ports. */
export function dock(sim: Sim, a: Vessel, pa: string, b: Vessel, pb: string): void {
  const u = sim.u,
    sa = portSide(a, pa),
    sb = portSide(b, pb),
    ma = massProps(a),
    mb = massProps(b),
    A = topo(a).byId.get(pa)!,
    B = b.parts.find((p) => p.id === pb)!,
    M = ma.m + mb.m,
    vel = scale(add(scale(a.v, ma.m), scale(b.v, mb.m)), 1 / M),
    members = { ...membersOf(a), ...membersOf(b) };
  if (sa === sb) flipParts(b.parts);
  const zFace = A.pos[2] + (sa * def(A).h) / 2,
    shift: V3 = [A.pos[0] - B.pos[0], A.pos[1] - B.pos[1], zFace + (sa * def(B).h) / 2 - B.pos[2]];
  // Re-root the visitor at its port.
  const byId = new Map(b.parts.map((p) => [p.id, p]));
  let cur: VPart | undefined = B,
    prev: string | null = null,
    prevAt: VPart['at'] = sa > 0 ? 'top' : 'bottom';
  while (cur) {
    const next: VPart | undefined = cur.parent ? byId.get(cur.parent) : undefined,
      at: VPart['at'] = cur.at;
    cur.parent = prev;
    cur.at = prevAt;
    prevAt = at;
    prev = cur.id;
    cur.cool = undefined;
    cur = next;
  }
  const to = rename(b.parts, b.id, new Set(a.parts.map((p) => p.id)));
  B.parent = pa;
  for (const p of b.parts) {
    // Visiting engines stay off until commanded.
    if (def(p).engine && def(p).engine!.fuel !== 'solid') p.on = false;
    p.pos = add(p.pos, shift);
  }
  A.dock = { other: B.id };
  a.members = members;
  a.parts.push(...b.parts);
  a.rev++;
  a.fuelLines.push(...b.fuelLines.map(([x, y]): [string, string] => [to.get(x)!, to.get(y)!]));
  a.r = add(a.r, qrot(a.q, sub(massProps(a).com, ma.com)));
  a.v = vel;
  a.w = [0, 0, 0];
  a.push = null;
  b.push = null;
  if (a.kind === 'debris') a.kind = b.kind;
  for (const p of b.parts) for (const c of p.crew) if (u.crew[c]) u.crew[c].vessel = a.id;
  if (a.ap?.kind === 'dock' || a.ap?.kind === 'rendezvous') a.ap = null;
  if (a.target?.id === b.id) a.target = null;
  a.att = null;
  a.throttle = 0;
  u.vessels = u.vessels.filter((x) => x !== b);
  sim.touch(b);
  sim.touch(a);
  for (const x of u.vessels) if (x.target?.id === b.id) x.target = { kind: 'vessel', id: a.id };
  u.flags[`docked:${a.id}`] = u.ut;
  u.flags[`docked:${b.id}`] = u.ut;
  sim.event(a, 'docked', `${b.name} (${b.id}) docked to ${a.name} (${a.id}) and is now part of ${a.id}.`, true);
}

/** Opens a docked port. Returns the vessel that leaves. */
export function undock(sim: Sim, v: Vessel, port: string): Vessel {
  const p = topo(v).byId.get(port)!,
    other = topo(v).byId.get(p.dock!.other)!,
    lead = v.id,
    group = subtree(v, p.parent === other.id ? p.id : other.id),
    inGroup = new Set(group);
  delete p.dock;
  p.cool = other.cool = sim.u.ut + 90;
  const [n] = regroup(sim, v, [v.parts.filter((x) => !inGroup.has(x)), group], 0.4),
    leaves = n.id === lead ? v : n,
    stays = leaves === n ? v : n;
  for (const x of [leaves, stays]) {
    x.att = null;
    x.settled = true;
  }
  sim.event(stays, 'undocked', `${leaves.name} (${leaves.id}) undocked from ${stays.name} (${stays.id}).`);
  return leaves;
}

const DOCK = { range: 0.7, align: Math.cos((18 * Math.PI) / 180), speed: 0.8 };
/** Docking capture and collisions between nearby vessels. */
export function proximity(sim: Sim, a: Vessel, b: Vessel): void {
  const d = sub(b.r, a.r),
    gap = len(d),
    size = (v: Vessel): number => Math.max(topo(v).topZ - topo(v).bottomZ, 2 * topo(v).maxR) / 2 + 1;
  if (gap > size(a) + size(b) + 2) return;
  const rel = sub(b.v, a.v),
    speed = len(rel),
    u = sim.u;
  let near = false;
  for (const p of a.parts) {
    if (!def(p).port || p.dock || a.parts.some((x) => x.dock?.other === p.id)) continue;
    for (const o of b.parts) {
      if (def(o).port !== def(p).port || o.dock || b.parts.some((x) => x.dock?.other === o.id)) continue;
      const x = portPose(a, p.id)!,
        y = portPose(b, o.id)!,
        off = len(sub(y.r, x.r));
      if ((p.cool ?? 0) > u.ut || (o.cool ?? 0) > u.ut) {
        near ||= off < 2;
        continue;
      }
      if (off < (def(p).port === 99 ? 8 : 2)) near = true;
      if (off < DOCK.range && dot(x.axis, y.axis) < -DOCK.align && speed < DOCK.speed) {
        // An asteroid is always the passive side so the tug keeps its nose and identity.
        const host = a.kind === 'rock' ? b : b.kind === 'rock' ? a : massProps(a).m >= massProps(b).m ? a : b;
        if (host === a) dock(sim, a, p.id, b, o.id);
        else dock(sim, b, o.id, a, p.id);
        return;
      }
    }
  }
  if (near && speed < 1.5) return;
  // Treat hulls as capsules along their long axes.
  const seg = (v: Vessel): [V3, V3, number] => {
    const t = topo(v),
      c = massProps(v).com[2],
      n = noseOf(v),
      R = Math.max(...v.parts.filter((p) => !def(p).radial).map((p) => def(p).d)) / 2;
    return [add(v.r, scale(n, t.topZ - c - R * 0.5)), add(v.r, scale(n, t.bottomZ - c + R * 0.5)), R];
  };
  const [a0, a1, ra] = seg(a),
    [b0, b1, rb] = seg(b);
  let best = Infinity;
  for (let i = 0; i <= 8; i++)
    for (let j = 0; j <= 8; j++)
      best = Math.min(best, len(sub(add(scale(a0, 1 - i / 8), scale(a1, i / 8)), add(scale(b0, 1 - j / 8), scale(b1, j / 8)))));
  if (best > (ra + rb) * 0.9 || dot(rel, d) > 0) return;
  if (speed > 4) {
    const rock = a.kind === 'rock' ? a : b.kind === 'rock' ? b : null,
      hit = rock === a ? b : a;
    if (rock) {
      // Ejecta double the momentum delivered by a hypervelocity impact.
      const k = (2 * massProps(hit).m) / massProps(rock).m;
      rock.v = add(rock.v, scale(sub(hit.v, rock.v), k));
      sim.touch(rock);
      sim.event(
        rock,
        'impact_delivered',
        `${hit.name} struck ${rock.name} at ${speed.toFixed(0)} m/s, changing its velocity by ${(k * speed).toFixed(2)} m/s.`,
        true,
      );
      destroy(
        sim,
        hit,
        hit.parts.map((p) => p.id),
        'hit the asteroid',
      );
      return;
    }
    const why = `collided with another vessel at ${speed.toFixed(1)} m/s`;
    destroy(
      sim,
      a,
      a.parts.map((p) => p.id),
      why,
    );
    destroy(
      sim,
      b,
      b.parts.map((p) => p.id),
      why,
    );
    return;
  }
  const n = norm(d),
    ma = massProps(a).m,
    mb = massProps(b).m,
    j = -1.3 * dot(rel, n);
  a.v = add(a.v, scale(n, (-j * mb) / (ma + mb)));
  b.v = add(b.v, scale(n, (j * ma) / (ma + mb)));
  sim.touch(a);
  sim.touch(b);
  sim.event(a, 'bump', `${a.name} bumped ${b.name} at ${speed.toFixed(2)} m/s.`);
}
