import { z } from 'zod';
import { add, angleBetween, DEG, dot, len, norm, qconj, qrot, scale, sub, type V3 } from '../../core/vec.ts';
import { air, bodyAbs, slope, surfaceHeight, latLonDir, toInertial } from '../../core/bodies.ts';
import { type Conic, kepler } from '../../core/orbit.ts';
import { RESOURCES, type PartDef } from '../../core/parts.ts';
import { check, type Design } from '../../core/design.ts';
import { STOCK } from '../../core/stock.ts';
import { type Node, type Universe, type Vessel, type VPart } from '../../core/types.ts';
import { DAY, wind } from '../../core/environment.ts';
import { appetite, doseRate, label, RATION, reliability, signalDelay, canObey } from '../../core/hazards.ts';
import { causesFor, kits } from '../../core/faults.ts';
import { actual, shown } from '../../core/instruments.ts';
import { lockedParts } from '../../missions/campaign.ts';
import { analyse, capacity, crewOf, def, massProps, natural, total } from '../../core/vessel.ts';
import { altitude, bodyOf, airspeed, noseOf, orbitOf, pitchHeading, portPose, relTarget, targetDir, VARS } from '../../core/telemetry.ts';
import { burnTime, impact } from '../../core/guidance.ts';
import { impactPoint, predict, type Patch } from '../../core/predict.ts';
import { closestApproach, conicOf, nodeDv } from '../../core/planner.ts';
import { powerRates, situation } from '../../core/operations.ts';
import { type Assist } from '../../missions/types.ts';
import { type Client, type Role, type Session } from '../session.ts';

/** A problem the caller can fix. */
export class ToolError extends Error {}
export const fail = (m: string): never => {
  throw new ToolError(m);
};

export interface Tool {
  desc: string;
  input: z.ZodObject;
  assist?: Assist;
  roles?: Role[];
  reads?: boolean;
  run: (s: Session, a: any, c: Client) => unknown;
  /** True when these arguments change nothing in the simulated world. */ inert?: (args: any) => boolean;
}

export const num = z.number().finite();
export const vessel = z.string().describe('Vessel id or name');
export const F: Role[] = ['director', 'pilot'],
  N: Role[] = ['director', 'navigator', 'pilot'],
  E: Role[] = ['director', 'engineer'],
  S: Role[] = ['director', 'scientist', 'pilot'];

export const bodyBy = (s: Session, id: string) => {
  const l = s.sim.u.sys.bodies,
    k = id.toLowerCase();
  return Object.hasOwn(l, k) ? l[k] : undefined;
};
export const pick = (s: Session, id?: string): Vessel => {
  const u = s.sim.u,
    list = u.vessels.filter((v) => v.kind === 'craft'),
    names = list.map((v) => `${v.id} (${v.name})`).join(', ') || 'none; launch one first';
  if (id === undefined) return list.length === 1 ? list[0] : fail(`Specify vessel. Vessels: ${names}.`);
  const v = s.sim.find(id);
  if (!v) return fail(`No vessel '${id}'. Vessels: ${names}.`);
  return v;
};
/** Refuses commands to a vessel that cannot hear or act on them. */
export const command = (s: Session, id?: string, reset = false): Vessel => {
  const v = pick(s, id);
  if (v.kind === 'debris') fail(`${v.name} is debris and has no controls.`);
  if (v.dead) fail(`${v.name} has no electric charge and cannot respond. Advance time to let solar panels recharge it, if it has any.`);
  if (crewOf(v).length && s.sim.u.ut < (v.blackout ?? 0) && !v.parts.some((p) => def(p).probe))
    fail(`The crew of ${v.name} are unconscious until UT ${v.blackout!.toFixed(0)}. Programs keep running.`);
  if (!crewOf(v).length) {
    if (!v.parts.some((p) => def(p).probe)) fail(`${v.name} has no crew aboard and no probe core, so nobody can operate it.`);
    if (!canObey(v) && !reset)
      fail(
        `The probe core of ${v.name} has failed and there is no spare, so it accepts no commands. A running program continues. Try part_action {action:"reset", part:"${v.parts.find((p) => def(p).probe)!.id}"} or a repair by crew.`,
      );
    if (!v.link.ok)
      fail(
        `NO SIGNAL: ${v.name} is out of contact (blocked line of sight, or out of antenna range). It keeps running its uploaded program. Advance until 'link == 1', or provide a relay.`,
      );
  }
  return v;
};
/** Same check for commands that will travel by radio. */
export const checkCommand = (s: Session, id: string): Vessel => command(s, id);
export const delayTo = (u: Universe, v: Vessel): number =>
  signalDelay(u, v, len(sub(add(bodyAbs(u.sys, v.body, u.ut).r, v.r), bodyAbs(u.sys, u.sys.home, u.ut).r)));
export const km = (m: number): number => Math.round(m) / 1000;
export const info = (d: PartDef): Record<string, unknown> => {
  const { id, name, cat, mass, cost, d: diameter, h, desc, maxTemp, crash } = d,
    e = d.engine;
  return {
    id,
    name,
    cat,
    mass,
    cost,
    diameter,
    height: h,
    mount: d.radial ? 'side' : 'stack',
    desc,
    maxTemp,
    crash,
    res: d.res,
    crew: d.crew,
    probe: d.probe,
    torque: d.torque,
    draw: d.draw,
    engine: e && {
      thrustVac: e.thrust,
      thrustAsl: Math.round((e.thrust * e.ispAsl) / e.ispVac),
      ispVac: e.ispVac,
      ispAsl: e.ispAsl,
      gimbal: e.gimbal,
      fuel: e.fuel,
      kgPerSec: +(e.thrust / e.ispVac / 9.80665).toFixed(2),
      ec: e.ec,
      ignitions: e.ignitions,
      min_throttle: e.min,
    },
    chute: d.chute,
    solar: d.solar,
    gen: d.gen,
    antenna: d.antenna,
    port: d.port,
    leg: d.leg,
    fin: d.fin,
    rcs: d.rcs,
    drill: d.drill,
    refine: d.refine,
    wheel: d.wheel,
    recycle: d.recycle,
    shelter: d.shelter,
  };
};

/** Terrain and speed where an unbraked path meets the ground. */
export const ground = (s: Session, id: string, at: { lat: number; lon: number }, ut: number, c: Conic): Record<string, number> => {
  const b = s.sim.u.sys.bodies[id],
    d = latLonDir(at.lat, at.lon),
    k = kepler(b.mu, c.r, c.v, ut - c.t),
    wind = (2 * Math.PI) / b.rotPeriod;
  return {
    ut,
    latitude: at.lat,
    longitude: at.lon,
    terrain_height: surfaceHeight(b, d),
    slope: slope(b, d),
    speed: len(sub(k.v, [-wind * k.r[1], wind * k.r[0], 0])),
  };
};
export function patchView(s: Session, p: Patch): Record<string, unknown> {
  const b = s.sim.u.sys.bodies[p.conic.body],
    o = p.o,
    R = b.radius;
  return {
    body: b.id,
    from_ut: p.conic.t,
    to_ut: Number.isFinite(p.end) ? p.end : null,
    ends_with:
      p.reason === 'orbit'
        ? 'stays in this orbit'
        : p.reason === 'air'
          ? 'atmosphere entry'
          : p.reason === 'exit'
            ? `leaves to ${p.next}`
            : p.reason === 'enter'
              ? `enters ${p.next}`
              : p.reason === 'node'
                ? 'node burn'
                : p.reason,
    periapsis_km: km(o.pe - R),
    apoapsis_km: Number.isFinite(o.ap) ? km(o.ap - R) : 'escape',
    eccentricity: o.ecc,
    inclination: o.inc / DEG,
    period: Number.isFinite(o.period) ? o.period : null,
    periapsis_ut: p.conic.t + o.tPe,
    speed_at_periapsis: Math.sqrt(b.mu * (2 / o.pe - 1 / o.sma)),
    ...(p.reason === 'impact' ? { impact: ground(s, b.id, impactPoint(s.sim.u.sys, p), p.end, p.conic) } : {}),
    ...(p.reason === 'exit' && p.o.ecc > 1 ? { excess_speed: Math.sqrt(-b.mu / o.sma) } : {}),
  };
}
export const path = (s: Session, v: Vessel, nodes = v.nodes, revs = 1): Record<string, unknown>[] =>
  // A burn that has begun is no longer ahead of the vessel.
  predict(
    s.sim.u.sys,
    conicOf(s.sim.u, v),
    nodes.filter((n) => n.ut >= s.sim.u.ut),
    { revs },
  ).map((p) => patchView(s, p));

/** Compact flight state for one vessel, as its instruments give it. */
export function status(s: Session, real: Vessel): Record<string, unknown> {
  const u = s.sim.u,
    v = shown(real),
    b = bodyOf(u, v),
    o = orbitOf(u, v),
    get = (k: string): number => VARS[k][1](u, v),
    mp = massProps(v),
    st = analyse(v, true),
    // Current is measured directly and shows what any fault does to it.
    pr = powerRates(u, actual(v)),
    work = v.parts.reduce((n, p) => n + (!p.on ? 0 : def(p).drill && v.ground ? 5 : def(p).refine && total(v, 'ore') > 0 ? 8 : 0), 0),
    dir = targetDir(u, v),
    w = s.sim.where(v);
  const t = v.target ? relTarget(u, v) : null,
    hit = !v.ground && o.pe < b.radius + (b.atm ? 0 : b.relief) ? impact(u, v) : null,
    a = air(b, altitude(u, v));
  const other = v.target?.kind === 'vessel' ? u.vessels.find((x) => x.id === v.target!.id) : null;
  return {
    id: v.id,
    name: v.name,
    body: v.body,
    situation: v.ground
      ? v.launched === null
        ? 'on the pad'
        : situation(u, v) + (v.ground.tipped ? ' (tipped over)' : '')
      : situation(u, v),
    biome: w.biome,
    ut: u.ut,
    met: get('met'),
    position: { altitude: get('altitude'), agl: get('agl'), latitude: w.lat, longitude: w.lon },
    speed: {
      orbital: get('orbital_speed'),
      surface: bodyOf(u, v).kind === 'star' ? undefined : get('surface_speed'),
      ...(v.ground ? {} : { course: course(u, v) }),
      vertical: get('vertical_speed'),
      horizontal: get('horizontal_speed'),
    },
    ...(v.ground
      ? {}
      : {
          orbit: {
            periapsis: o.pe - b.radius,
            apoapsis: Number.isFinite(o.ap) ? o.ap - b.radius : 'escape',
            eccentricity: o.ecc,
            inclination: o.inc / DEG,
            ascending_node: o.lan / DEG,
            period: Number.isFinite(o.period) ? o.period : null,
            eta_periapsis: o.tPe,
            eta_apoapsis: Number.isFinite(o.tAp) ? o.tAp : null,
          },
        }),
    ...(a.rho > 0 && !v.ground ? { air: { q: get('q'), mach: get('mach'), pressure: a.p } } : {}),
    attitude: {
      mode: v.att?.mode ?? 'free',
      pitch: get('pitch'),
      heading: get('heading'),
      error: dir ? angleBetween(noseOf(v), dir) / DEG : null,
      rcs: v.rcs,
    },
    propulsion: {
      throttle: v.throttle,
      // The mass of a natural body is found by pushing it, not by looking.
      ...(natural(v) ? { mass_unknown: true } : { mass: mp.m }),
      thrust: get('thrust'),
      max_thrust: get('max_thrust'),
      twr_here: get('twr'),
      twr_at_surface: get('max_thrust') / ((mp.m * b.mu) / b.radius ** 2),
      dv_active_stage: st[0]?.dvVac ?? 0,
      dv_total_vac: st.reduce((x, y) => x + y.dvVac, 0),
    },
    next_stage: v.stages[0] ?? null,
    stages_left: v.stages.length,
    resources: Object.fromEntries(
      RESOURCES.filter((r) => capacity(v, r) > 0 && !natural(v)).map((r) => [r, `${total(v, r).toFixed(1)}/${capacity(v, r).toFixed(0)}`]),
    ),
    power: { generation: pr.gen, use: pr.use + work, sunlight: v.parts.some((p) => def(p).solar) ? pr.sun : undefined },
    link: v.link.ok ? v.link.via : 'NO SIGNAL',
    crew: crewOf(v),
    ...careOf(s, real),
    ...(v.nodes.length ? { nodes: v.nodes.map((n) => ({ ...n, dv: nodeDv(n), eta: n.ut - u.ut })) } : {}),
    ...(v.ap ? { autopilot: `${v.ap.kind}: ${v.ap.phase}` } : {}),
    ...(v.prog
      ? { program: v.prog.done ? 'finished' : `phase ${v.prog.phase} ${v.prog.src.phases[v.prog.phase]?.name ?? ''}`.trim() }
      : {}),
    ...(hit
      ? { impact: { ...ground(s, b.id, hit, hit.ut, conicOf(u, v)), ...(b.atm ? { note: 'ignores air; see predict_landing' } : {}) } }
      : {}),
    ...(t
      ? {
          target: {
            id: v.target!.id,
            distance: len(t.r),
            relative_speed: len(t.v),
            closing_speed: -dot(t.v, norm(t.r)),
            ...(other && other.body === v.body && !v.ground && !other.ground
              ? { closest_approach: closestApproach(u, v, other, Math.min(2 * o.period, 1e6) || 1e4) }
              : {}),
            ...portInfo(v, other),
            ...(v.ground && v.launched === null && other ? launchPlane(s, v, other) : {}),
          },
        }
      : {}),
    ...(v.ground?.tipped || get('temperature') > 0.7
      ? {
          alert: v.ground?.tipped
            ? 'tipped over; part_action self_right may work in low gravity'
            : `hottest part at ${(get('temperature') * 100).toFixed(0)}% of its limit`,
        }
      : {}),
  };
}
/** Thins long sample tables, keeping the heading and the last row. */
export function thin(x: unknown): unknown {
  const t = (x as { samples?: string[] }).samples;
  if (!Array.isArray(t) || t.length < 27) return x;
  const n = Math.ceil((t.length - 2) / 25),
    last = t.length - 1;
  (x as { samples: string[] }).samples = t.filter((_, i) => i === 0 || (last - i) % n === 0);
  return x;
}
/** Compass direction of travel over the surface, deg. */
export const course = (u: Universe, v: Vessel): number => pitchHeading(v.r, norm(airspeed(u, v))).heading;
/** Next times the resting vessel passes through the target's orbital plane, with the heading to fly. */
export function launchPlane(s: Session, v: Vessel, o: Vessel): Record<string, unknown> {
  const u = s.sim.u,
    b = bodyOf(u, v),
    n = norm(orbitOf(u, o).h),
    g = v.ground!,
    side = (t: number): number => dot(toInertial(b, g.dir, t), n),
    out: Record<string, number>[] = [];
  if (o.body !== v.body || Math.abs(n[2]) > 0.99999) return {};
  const step = b.rotPeriod / 200;
  for (let i = 0; i < 220 && out.length < 2; i++) {
    let lo = u.ut + i * step,
      hi = lo + step;
    if (side(lo) * side(hi) > 0) continue;
    for (let k = 0; k < 40; k++) {
      const m = (lo + hi) / 2;
      if (side(lo) * side(m) <= 0) hi = m;
      else lo = m;
    }
    const up = toInertial(b, g.dir, lo),
      go = norm([n[1] * up[2] - n[2] * up[1], n[2] * up[0] - n[0] * up[2], n[0] * up[1] - n[1] * up[0]]);
    out.push({ ut: lo, heading: pitchHeading(up, go).heading });
  }
  return { launch_into_plane: out.length ? out : 'the launch site never crosses this plane; use the inclination nearest to it' };
}
export function portInfo(v: Vessel, o: Vessel | null | undefined): Record<string, unknown> {
  if (!o) return {};
  const mine = v.parts.find((p) => def(p).port && !p.dock),
    pose = v.target?.port ? portPose(o, v.target.port) : null;
  if (!pose || !mine) return o.parts.some((p) => def(p).port) ? { note: 'set_target with port for docking guidance' } : {};
  const me = portPose(v, mine.id)!,
    d = sub(pose.r, me.r),
    rel = sub(v.v, o.v),
    ax = (x: V3): Record<string, number> => {
      const k = qrot(qconj(v.q), x);
      return { forward: k[2], right: k[0], up: k[1] };
    },
    along = -dot(d, pose.axis);
  return {
    my_port: mine.id,
    target_port: v.target!.port,
    port_distance: len(d),
    distance_along_port_axis: along,
    sideways_error: len(add(d, scale(pose.axis, along))),
    port_offset: ax(d),
    my_velocity_relative: ax(rel),
    ports_facing_error: 180 - angleBetween(me.axis, pose.axis) / DEG,
  };
}
/** Whether a vessel's condition can be known: by its own telemetry or by a manned or linked vessel close by. */
export const seen = (s: Session, v: Vessel): boolean =>
  crewOf(v).length > 0 ||
  (v.link.ok && !v.dead) ||
  s.sim.u.vessels.some(
    (o) => o !== v && o.kind === 'craft' && o.body === v.body && len(sub(o.r, v.r)) < 2000 && (crewOf(o).length > 0 || o.link.ok),
  );
export const known = (p: VPart): boolean => label(p) !== undefined;
/** The fault to be treated: the stated suspicion, or one already known. */
export function suspicion(p: VPart, said?: string): string {
  const name = label(p),
    all = causesFor(def(p)).join(', ') || 'none';
  if (!said && !name) fail(`State the suspected fault of ${p.id} in suspect. Possible for this part: ${all}. See get_guide diagnosis.`);
  const why = said ?? name!;
  return why === name || (causesFor(def(p)) as string[]).includes(why) ? why : fail(`'${why}' cannot occur in ${p.id}. Possible: ${all}.`);
}
/**
 * Lets time pass for a test or repair, then makes the instant reached real, since results are about to change it.
 * Returns what happened meanwhile.
 */
export function spend(s: Session, seconds: number): string[] {
  const r = s.sim.advance(seconds, { stop: 'none' });
  s.sim.commit();
  return r.events.map((e) => `[${e.ut.toFixed(1)}] ${e.type}: ${e.msg}`);
}
/** Hazard-related state, present only when relevant. */
export function careOf(s: Session, v: Vessel): Record<string, unknown> {
  const u = s.sim.u,
    who = crewOf(v),
    bad = v.parts.filter(known),
    delay = delayTo(u, v);
  return {
    ...(!seen(s, v)
      ? { condition: 'faults unknown: no telemetry, other figures are from tracking; inspect from within 2 km' }
      : bad.length
        ? { faults: bad.map((p) => `${p.id}: ${label(p)}`) }
        : {}),
    ...(u.realism.hidden && v.parts.some((p) => def(p).crew) ? { repair_kits: kits(v) } : {}),
    ...(delay >= 1 ? { signal_delay: delay } : {}),
    ...(who.length && u.realism.lifeSupport
      ? {
          supplies_days: total(v, 'supplies') / (appetite(v) * DAY),
          ...(who.some((n) => u.crew[n].hungry) ? { days_without_food: Math.max(...who.map((n) => (u.crew[n].hungry ?? 0) / DAY)) } : {}),
        }
      : {}),
    ...(who.length && u.realism.storms
      ? { radiation: { rate_per_day: doseRate(u, v), dose: Object.fromEntries(who.map((n) => [n, +(u.crew[n].dose ?? 0).toFixed(2)])) } }
      : {}),
  };
}
export const jet = (s: Session): string => {
  const u = s.sim.u,
    b = bodyBy(s, u.sys.home)!,
    l = [5000, 11000, 16000].map((h) => {
      const w = wind(u.sys.seed, b, h, u.ut);
      return `${Math.hypot(w.east, w.north).toFixed(0)} m/s at ${h / 1000} km`;
    });
  return l.join(', ');
};
export const brief = (s: Session, v: Vessel): Record<string, unknown> => {
  const u = s.sim.u,
    b = bodyOf(u, v),
    o = orbitOf(u, v),
    get = (k: string): number => VARS[k][1](u, v);
  return {
    id: v.id,
    name: v.name,
    body: v.body,
    situation: situation(u, v),
    altitude_km: km(altitude(u, v)),
    surface_speed: bodyOf(u, v).kind === 'star' ? undefined : get('surface_speed'),
    vertical_speed: get('vertical_speed'),
    ...(v.ground ? {} : { periapsis_km: km(o.pe - b.radius), apoapsis_km: Number.isFinite(o.ap) ? km(o.ap - b.radius) : 'escape' }),
    throttle: v.throttle,
    stage: v.stageNo,
    dv_total_vac: burnTime(v, 0).available,
    link: v.link.ok,
    ...(v.ap ? { autopilot: v.ap.phase } : {}),
    ...(v.prog && !v.prog.done ? { program_phase: v.prog.src.phases[v.prog.phase]?.name ?? v.prog.phase } : {}),
  };
};
export const nextId = (v: Vessel): number => v.nodes.reduce((m, n) => Math.max(m, n.id), 0) + 1;
export const placeNode = (v: Vessel, n: Omit<Node, 'id'>): Node => {
  const x = { id: nextId(v), ...n };
  v.nodes.push(x);
  v.nodes.sort((a, b) => a.ut - b.ut);
  return x;
};
export const FAR = 3e9;
/** Rejects times too distant to compute with. */
export const soon = (s: Session, t: number, what: string): number =>
  t <= s.sim.u.ut + FAR ? t : fail(`${what} is more than ${FAR} s ahead.`);
export const closed = (v: Vessel): void => {
  if (v.ground) fail(`${v.name} is on the surface; nodes apply to vessels in flight.`);
};
/** Trajectory just before a planned burn when earlier nodes exist. */
export const afterNodes = (s: Session, v: Vessel): Conic =>
  v.nodes.length
    ? (predict(s.sim.u.sys, conicOf(s.sim.u, v), v.nodes).filter((p) => p.conic.t >= v.nodes[v.nodes.length - 1].ut - 1e-6)[0]?.conic ??
      conicOf(s.sim.u, v))
    : conicOf(s.sim.u, v);

export const designInput = z.union([
  z.string().describe('Name of a stock or saved design'),
  z.record(z.string(), z.any()).describe('Design object; see get_guide design'),
]);
export const partSchema = z
  .object({
    id: z.string(),
    part: z.string(),
    on: z.string().optional(),
    at: z.enum(['top', 'bottom', 'side']).optional(),
    count: num.optional(),
    angle: num.optional(),
    offset: num.optional(),
    fill: num.optional(),
    thrustLimit: num.optional(),
  })
  .strict();
export const designSchema = z
  .object({
    name: z.string().min(1).max(60),
    description: z.string().optional(),
    parts: z.array(partSchema).min(1),
    stages: z.array(z.array(z.string())).optional(),
    fuelLines: z.array(z.tuple([z.string(), z.string()])).optional(),
  })
  .strict();
export const load = (s: Session, d: unknown): Design => {
  if (typeof d === 'string' && d.trim().startsWith('{')) {
    try {
      d = JSON.parse(d);
    } catch (e) {
      return fail(`design is not valid JSON: ${(e as Error).message}`);
    }
  }
  if (typeof d === 'string') {
    const n = d.toLowerCase(),
      f = s.designs.find((x) => x.name.toLowerCase() === n) ?? STOCK.find((x) => x.name.toLowerCase() === n);
    return f ?? fail(`No design '${d}'. Available: ${[...s.designs, ...STOCK].map((x) => x.name).join(', ')}.`);
  }
  const r = designSchema.safeParse(d);
  return r.success
    ? (r.data as Design)
    : fail(
        'Invalid design: ' +
          r.error.issues
            .slice(0, 8)
            .map((i) => `${i.path.join('.') || 'design'}: ${i.message}`)
            .join('; '),
      );
};
export const reportOf = (d: Design, crew?: number, u?: Universe): Record<string, unknown> => {
  const { craft, stages, ...r } = check(d, crew);
  void craft;
  const rel =
      craft && u?.realism.failures
        ? { standard: reliability(craft.parts, 'standard'), high_grade: reliability(craft.parts, 'high') }
        : undefined,
    locked = craft && u?.campaign ? lockedParts(u, craft) : [];
  const eats =
    craft && u?.realism.lifeSupport && r.summary?.crewIncluded
      ? {
          life_support_days:
            total(craft, 'supplies') /
            (r.summary.crewIncluded * RATION * (1 - Math.max(0, ...craft.parts.map((p) => def(p).recycle ?? 0)))),
        }
      : {};
  if (locked.length) r.warnings.push('Locked parts: ' + locked.join(', '));
  return {
    ...r,
    ...eats,
    ...(rel ? { reliability: rel } : {}),
    stages: stages?.map((x) => ({
      stage: x.stage,
      parts: x.parts,
      mass_start: x.massStart,
      mass_end: x.massEnd,
      twr_sea_level: x.twrAsl,
      twr_vac: x.twrVac,
      dv_vac: x.dvVac,
      dv_sea_level: x.dvAsl,
      burn_time: x.burnTime,
      isp_vac: x.ispVac,
    })),
  };
};

export const pilotPlan = (
  s: Session,
  v: Vessel,
  n: Omit<Node, 'id'>,
  addIt: boolean,
  extra: Record<string, unknown>,
): Record<string, unknown> => {
  const node = addIt ? placeNode(v, n) : n,
    need = nodeDv(n),
    bt = burnTime(v, need);
  return {
    ...extra,
    node,
    dv: need,
    eta: n.ut - s.sim.u.ut,
    burn_time: bt.t,
    dv_available: bt.available,
    ...(bt.ok ? {} : { warning: 'Not enough delta-v aboard for this burn.' }),
    added: addIt,
    trajectory: path(s, v, addIt ? v.nodes : [...v.nodes, { id: 0, ...n }]).filter(
      (x) => (x.from_ut as number) >= Math.min(...v.nodes.map((q) => q.ut), n.ut) - 1e-6,
    ),
  };
};
