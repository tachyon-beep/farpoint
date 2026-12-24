import { z } from 'zod';
import { add, angleBetween, DEG, dot, len, norm, qconj, qrot, scale, sub, type V3 } from '../core/vec.ts';
import { air, bodyAbs, bodyState, latLon, flattest, richest, richness, slope, surfaceHeight, latLonDir, terrain, toInertial } from '../core/bodies.ts';
import { compile } from '../core/expr.ts';
import { type Conic, kepler, orbitInfo } from '../core/orbit.ts';
import { PARTS, RESOURCES, type PartDef, type Resource } from '../core/parts.ts';
import { check, costOf, type Design } from '../core/design.ts';
import { STOCK } from '../core/stock.ts';
import type { Autopilot, Node, Universe, Vessel, VPart } from '../core/types.ts';
import { activeFlare, DAY, dustFactor, inShadow, warnedFlares, wind } from '../core/environment.ts';
import { appetite, doseRate, fit, type Grade, GRADES, loadLimit, RATION, reliability, repairPart, resetPart, signalDelay } from '../core/hazards.ts';
import { abandon, accept, funds, lockedParts, lockOf, progress, research, TECH, UPKEEP } from '../missions/campaign.ts';
import { renderMap, renderVessel } from './render.ts';
import { stateView, systemView } from './views.ts';
import { analyse, capacity, crewOf, def, massProps, topo, total } from '../core/vessel.ts';
import { altitude, bodyOf, airspeed, MODES, noseOf, orbitOf, pitchHeading, portPose, relTarget, targetDir, VARS } from '../core/telemetry.ts';
import { act, burnTime, evalOn, impact, nodeVector, setAttitude, startNode } from '../core/guidance.ts';
import { impactPoint, nextEvent, predict, type Patch } from '../core/predict.ts';
import { assess, closestApproach, conicOf, nodeDv, optimise, planIntercept, planManeuver, planTransfer } from '../core/planner.ts';
import { lint, type Program } from '../core/program.ts';
import { evaAllowed, EXPERIMENTS, forecast, moveCrew, powerRates, recover, sample, situation, transmit } from '../core/operations.ts';
import { fireStage, separate, undock } from '../core/structure.ts';
import { MISSIONS, missionById } from '../missions/library.ts';
import { report } from '../missions/score.ts';
import type { Assist } from '../missions/types.ts';
import { GUIDE } from './guide.ts';
import type { Client, Role, Session } from './session.ts';

/** A problem the caller can fix. */
export class ToolError extends Error {}
const fail = (m: string): never => { throw new ToolError(m); };

export interface Tool {
  desc: string; input: z.ZodObject; assist?: Assist; roles?: Role[]; reads?: boolean; run: (s: Session, a: any, c: Client) => unknown;
}

const num = z.number().finite();
const vessel = z.string().describe('Vessel id or name');
const F: Role[] = ['director', 'pilot'], N: Role[] = ['director', 'navigator', 'pilot'], E: Role[] = ['director', 'engineer'], S: Role[] = ['director', 'scientist', 'pilot'];

const bodyBy = (s: Session, id: string) => { const l = s.sim.u.sys.bodies, k = id.toLowerCase(); return Object.hasOwn(l, k) ? l[k] : undefined; };
const pick = (s: Session, id?: string): Vessel => {
  const u = s.sim.u, list = u.vessels.filter((v) => v.kind === 'craft'), names = list.map((v) => `${v.id} (${v.name})`).join(', ') || 'none; launch one first';
  if (id === undefined) return list.length === 1 ? list[0] : fail(`Specify vessel. Vessels: ${names}.`);
  const v = s.sim.find(id);
  if (!v) return fail(`No vessel '${id}'. Vessels: ${names}.`);
  return v;
};
/** Refuses commands to a vessel that cannot hear or act on them. */
const command = (s: Session, id?: string): Vessel => {
  const v = pick(s, id);
  if (v.kind === 'debris') fail(`${v.name} is debris and has no controls.`);
  if (v.dead) fail(`${v.name} has no electric charge and cannot respond. Advance time to let solar panels recharge it, if it has any.`);
  if (crewOf(v).length && s.sim.u.ut < (v.blackout ?? 0) && !v.parts.some((p) => def(p).probe)) fail(`The crew of ${v.name} are unconscious until UT ${v.blackout!.toFixed(0)}. Programs keep running.`);
  if (!crewOf(v).length) {
    if (!v.parts.some((p) => def(p).probe)) fail(`${v.name} has no crew aboard and no probe core, so nobody can operate it.`);
    if (!v.link.ok) fail(`NO SIGNAL: ${v.name} is out of contact (blocked line of sight, or out of antenna range). It keeps running its uploaded program. Advance until 'link == 1', or provide a relay.`);
  }
  return v;
};
/** Same check for commands that will travel by radio. */
export const checkCommand = (s: Session, id: string): Vessel => command(s, id);
export const delayTo = (u: Universe, v: Vessel): number => signalDelay(u, v, len(sub(add(bodyAbs(u.sys, v.body, u.ut).r, v.r), bodyAbs(u.sys, u.sys.home, u.ut).r)));
const km = (m: number): number => Math.round(m) / 1000;
const info = (d: PartDef): Record<string, unknown> => {
  const { id, name, cat, mass, cost, d: diameter, h, desc, maxTemp, crash } = d, e = d.engine;
  return {
    id, name, cat, mass, cost, diameter, height: h, mount: d.radial ? 'side' : 'stack', desc, maxTemp, crash, res: d.res, crew: d.crew, probe: d.probe, torque: d.torque, draw: d.draw,
    engine: e && { thrustVac: e.thrust, thrustAsl: Math.round((e.thrust * e.ispAsl) / e.ispVac), ispVac: e.ispVac, ispAsl: e.ispAsl, gimbal: e.gimbal, fuel: e.fuel, kgPerSec: +(e.thrust / e.ispVac / 9.80665).toFixed(2), ec: e.ec, ignitions: e.ignitions, min_throttle: e.min },
    chute: d.chute, solar: d.solar, gen: d.gen, antenna: d.antenna, port: d.port, leg: d.leg, fin: d.fin, rcs: d.rcs, drill: d.drill, refine: d.refine, wheel: d.wheel, recycle: d.recycle, shelter: d.shelter,
  };
};

/** Terrain and speed where an unbraked path meets the ground. */
const ground = (s: Session, id: string, at: { lat: number; lon: number }, ut: number, c: Conic): Record<string, number> => {
  const b = s.sim.u.sys.bodies[id], d = latLonDir(at.lat, at.lon), k = kepler(b.mu, c.r, c.v, ut - c.t), wind = (2 * Math.PI) / b.rotPeriod;
  return { ut, latitude: at.lat, longitude: at.lon, terrain_height: surfaceHeight(b, d), slope: slope(b, d), speed: len(sub(k.v, [-wind * k.r[1], wind * k.r[0], 0])) };
};
function patchView(s: Session, p: Patch): Record<string, unknown> {
  const b = s.sim.u.sys.bodies[p.conic.body], o = p.o, R = b.radius;
  return {
    body: b.id, from_ut: p.conic.t, to_ut: Number.isFinite(p.end) ? p.end : null,
    ends_with: p.reason === 'orbit' ? 'stays in this orbit' : p.reason === 'air' ? 'atmosphere entry' : p.reason === 'exit' ? `leaves to ${p.next}` : p.reason === 'enter' ? `enters ${p.next}` : p.reason === 'node' ? 'node burn' : p.reason,
    periapsis_km: km(o.pe - R), apoapsis_km: Number.isFinite(o.ap) ? km(o.ap - R) : 'escape', eccentricity: o.ecc, inclination: o.inc / DEG, period: Number.isFinite(o.period) ? o.period : null,
    periapsis_ut: p.conic.t + o.tPe, speed_at_periapsis: Math.sqrt(b.mu * (2 / o.pe - 1 / o.sma)),
    ...(p.reason === 'impact' ? { impact: ground(s, b.id, impactPoint(s.sim.u.sys, p), p.end, p.conic) } : {}),
    ...(p.reason === 'exit' && p.o.ecc > 1 ? { excess_speed: Math.sqrt(-b.mu / o.sma) } : {}),
  };
}
const path = (s: Session, v: Vessel, nodes = v.nodes, revs = 1): Record<string, unknown>[] => predict(s.sim.u.sys, conicOf(s.sim.u, v), nodes, { revs }).map((p) => patchView(s, p));

/** Compact flight state for one vessel. */
export function status(s: Session, v: Vessel): Record<string, unknown> {
  const u = s.sim.u, b = bodyOf(u, v), o = orbitOf(u, v), get = (k: string): number => VARS[k][1](u, v), mp = massProps(v), st = analyse(v, true), pr = powerRates(u, v), work = v.parts.reduce((n, p) => n + (!p.on ? 0 : def(p).drill && v.ground ? 5 : def(p).refine && total(v, 'ore') > 0 ? 8 : 0), 0), dir = targetDir(u, v), w = s.sim.where(v);
  const t = v.target ? relTarget(u, v) : null, hit = !v.ground && o.pe < b.radius + (b.atm ? 0 : b.relief) ? impact(u, v) : null, a = air(b, altitude(u, v));
  const other = v.target?.kind === 'vessel' ? u.vessels.find((x) => x.id === v.target!.id) : null;
  return {
    id: v.id, name: v.name, body: v.body, situation: v.ground ? (v.launched === null ? 'on the pad' : situation(u, v) + (v.ground.tipped ? ' (tipped over)' : '')) : situation(u, v), biome: w.biome, ut: u.ut, met: get('met'),
    position: { altitude: get('altitude'), agl: get('agl'), latitude: w.lat, longitude: w.lon },
    speed: { orbital: get('orbital_speed'), surface: bodyOf(u, v).kind === 'star' ? undefined : get('surface_speed'), ...(v.ground ? {} : { course: course(u, v) }), vertical: get('vertical_speed'), horizontal: get('horizontal_speed') },
    ...(v.ground ? {} : { orbit: { periapsis: o.pe - b.radius, apoapsis: Number.isFinite(o.ap) ? o.ap - b.radius : 'escape', eccentricity: o.ecc, inclination: o.inc / DEG, ascending_node: o.lan / DEG, period: Number.isFinite(o.period) ? o.period : null, eta_periapsis: o.tPe, eta_apoapsis: Number.isFinite(o.tAp) ? o.tAp : null } }),
    ...(a.rho > 0 && !v.ground ? { air: { q: get('q'), mach: get('mach'), pressure: a.p } } : {}),
    attitude: { mode: v.att?.mode ?? 'free', pitch: get('pitch'), heading: get('heading'), error: dir ? angleBetween(noseOf(v), dir) / DEG : null, rcs: v.rcs },
    propulsion: { throttle: v.throttle, mass: mp.m, thrust: get('thrust'), max_thrust: get('max_thrust'), twr_here: get('twr'), twr_at_surface: get('max_thrust') / ((mp.m * b.mu) / b.radius ** 2), dv_active_stage: st[0]?.dvVac ?? 0, dv_total_vac: st.reduce((x, y) => x + y.dvVac, 0) },
    next_stage: v.stages[0] ?? null, stages_left: v.stages.length,
    resources: Object.fromEntries(RESOURCES.filter((r) => capacity(v, r) > 0).map((r) => [r, `${total(v, r).toFixed(1)}/${capacity(v, r).toFixed(0)}`])),
    power: { generation: pr.gen, use: pr.use + work, sunlight: v.parts.some((p) => def(p).solar) ? pr.sun : undefined }, link: v.link.ok ? v.link.via : 'NO SIGNAL', crew: crewOf(v),
    ...careOf(s, v),
    ...(v.nodes.length ? { nodes: v.nodes.map((n) => ({ ...n, dv: nodeDv(n), eta: n.ut - u.ut })) } : {}),
    ...(v.ap ? { autopilot: `${v.ap.kind}: ${v.ap.phase}` } : {}), ...(v.prog ? { program: v.prog.done ? 'finished' : `phase ${v.prog.phase} ${v.prog.src.phases[v.prog.phase]?.name ?? ''}`.trim() } : {}),
    ...(hit ? { impact: { ...ground(s, b.id, hit, hit.ut, conicOf(u, v)), ...(b.atm ? { note: 'ignores air; see predict_landing' } : {}) } } : {}),
    ...(t ? { target: { id: v.target!.id, distance: len(t.r), relative_speed: len(t.v), closing_speed: -dot(t.v, norm(t.r)), ...(other && other.body === v.body && !v.ground && !other.ground ? { closest_approach: closestApproach(u, v, other, Math.min(2 * o.period, 1e6) || 1e4) } : {}), ...portInfo(v, other), ...(v.ground && other ? launchPlane(s, v, other) : {}) } } : {}),
    ...(v.ground?.tipped || get('temperature') > 0.7 ? { alert: v.ground?.tipped ? 'tipped over; part_action self_right may work in low gravity' : `hottest part at ${(get('temperature') * 100).toFixed(0)}% of its limit` } : {}),
  };
}
/** Thins long sample tables, keeping the heading and the last row. */
function thin(x: unknown): unknown {
  const t = (x as { samples?: string[] }).samples;
  if (!Array.isArray(t) || t.length < 27) return x;
  const n = Math.ceil((t.length - 2) / 25), last = t.length - 1;
  (x as { samples: string[] }).samples = t.filter((_, i) => i === 0 || (last - i) % n === 0); return x;
}
/** Compass direction of travel over the surface, deg. */
const course = (u: Universe, v: Vessel): number => pitchHeading(v.r, norm(airspeed(u, v))).heading;
/** Next times the resting vessel passes through the target's orbital plane, with the heading to fly. */
function launchPlane(s: Session, v: Vessel, o: Vessel): Record<string, unknown> {
  const u = s.sim.u, b = bodyOf(u, v), n = norm(orbitOf(u, o).h), g = v.ground!, side = (t: number): number => dot(toInertial(b, g.dir, t), n), out: Record<string, number>[] = [];
  if (o.body !== v.body || Math.abs(n[2]) > 0.99999) return {};
  const step = b.rotPeriod / 200;
  for (let i = 0; i < 220 && out.length < 2; i++) {
    let lo = u.ut + i * step, hi = lo + step; if (side(lo) * side(hi) > 0) continue;
    for (let k = 0; k < 40; k++) { const m = (lo + hi) / 2; if (side(lo) * side(m) <= 0) hi = m; else lo = m; }
    const up = toInertial(b, g.dir, lo), go = norm([n[1] * up[2] - n[2] * up[1], n[2] * up[0] - n[0] * up[2], n[0] * up[1] - n[1] * up[0]]); out.push({ ut: lo, heading: pitchHeading(up, go).heading });
  }
  return { launch_into_plane: out.length ? out : 'the launch site never crosses this plane; use the inclination nearest to it' };
}
function portInfo(v: Vessel, o: Vessel | null | undefined): Record<string, unknown> {
  if (!o) return {};
  const mine = v.parts.find((p) => def(p).port && !p.dock), pose = v.target?.port ? portPose(o, v.target.port) : null;
  if (!pose || !mine) return o.parts.some((p) => def(p).port) ? { note: 'set_target with port for docking guidance' } : {};
  const me = portPose(v, mine.id)!, d = sub(pose.r, me.r), rel = sub(v.v, o.v), ax = (x: V3): Record<string, number> => { const k = qrot(qconj(v.q), x); return { forward: k[2], right: k[0], up: k[1] }; }, along = -dot(d, pose.axis);
  return { my_port: mine.id, target_port: v.target!.port, port_distance: len(d), distance_along_port_axis: along, sideways_error: len(add(d, scale(pose.axis, along))), port_offset: ax(d), my_velocity_relative: ax(rel), ports_facing_error: 180 - angleBetween(me.axis, pose.axis) / DEG };
}
/** Whether a vessel's condition can be known: by its own telemetry or by a manned or linked vessel close by. */
const seen = (s: Session, v: Vessel): boolean => crewOf(v).length > 0 || (v.link.ok && !v.dead) || s.sim.u.vessels.some((o) => o !== v && o.kind === 'craft' && o.body === v.body && len(sub(o.r, v.r)) < 2000 && (crewOf(o).length > 0 || o.link.ok));
const known = (p: VPart): boolean => !!p.fault && (p.fault !== 'leak' || !!p.told);
/** Hazard-related state, present only when relevant. */
function careOf(s: Session, v: Vessel): Record<string, unknown> {
  const u = s.sim.u, who = crewOf(v), bad = v.parts.filter(known), delay = delayTo(u, v);
  return {
    ...(!seen(s, v) ? { condition: 'faults unknown: no telemetry, other figures are from tracking; inspect from within 2 km' } : bad.length ? { faults: bad.map((p) => `${p.id}: ${p.fault}`) } : {}), ...(delay >= 1 ? { signal_delay: delay } : {}),
    ...(who.length && u.realism.lifeSupport ? { supplies_days: total(v, 'supplies') / (appetite(v) * DAY), ...(who.some((n) => u.crew[n].hungry) ? { days_without_food: Math.max(...who.map((n) => (u.crew[n].hungry ?? 0) / DAY)) } : {}) } : {}),
    ...(who.length && u.realism.storms ? { radiation: { rate_per_day: doseRate(u, v), dose: Object.fromEntries(who.map((n) => [n, +(u.crew[n].dose ?? 0).toFixed(2)])) } } : {}),
  };
}
const jet = (s: Session): string => { const u = s.sim.u, b = bodyBy(s, u.sys.home)!, l = [5000, 11000, 16000].map((h) => { const w = wind(u.sys.seed, b, h, u.ut); return `${Math.hypot(w.east, w.north).toFixed(0)} m/s at ${h / 1000} km`; }); return l.join(', '); };
const brief = (s: Session, v: Vessel): Record<string, unknown> => {
  const u = s.sim.u, b = bodyOf(u, v), o = orbitOf(u, v), get = (k: string): number => VARS[k][1](u, v);
  return {
    id: v.id, name: v.name, body: v.body, situation: situation(u, v), altitude_km: km(altitude(u, v)), surface_speed: bodyOf(u, v).kind === 'star' ? undefined : get('surface_speed'), vertical_speed: get('vertical_speed'),
    ...(v.ground ? {} : { periapsis_km: km(o.pe - b.radius), apoapsis_km: Number.isFinite(o.ap) ? km(o.ap - b.radius) : 'escape' }), throttle: v.throttle, stage: v.stageNo, dv_total_vac: burnTime(v, 0).available, link: v.link.ok, ...(v.ap ? { autopilot: v.ap.phase } : {}),
    ...(v.prog && !v.prog.done ? { program_phase: v.prog.src.phases[v.prog.phase]?.name ?? v.prog.phase } : {}),
  };
};
const nextId = (v: Vessel): number => v.nodes.reduce((m, n) => Math.max(m, n.id), 0) + 1;
const placeNode = (v: Vessel, n: Omit<Node, 'id'>): Node => { const x = { id: nextId(v), ...n }; v.nodes.push(x); v.nodes.sort((a, b) => a.ut - b.ut); return x; };
const FAR = 3e9;
/** Rejects times too distant to compute with. */
const soon = (s: Session, t: number, what: string): number => (t <= s.sim.u.ut + FAR ? t : fail(`${what} is more than ${FAR} s ahead.`));
const closed = (v: Vessel): void => { if (v.ground) fail(`${v.name} is on the surface; nodes apply to vessels in flight.`); };
/** Trajectory just before a planned burn when earlier nodes exist. */
const afterNodes = (s: Session, v: Vessel): Conic => (v.nodes.length ? predict(s.sim.u.sys, conicOf(s.sim.u, v), v.nodes).filter((p) => p.conic.t >= v.nodes[v.nodes.length - 1].ut - 1e-6)[0]?.conic ?? conicOf(s.sim.u, v) : conicOf(s.sim.u, v));

const designInput = z.union([z.string().describe('Name of a stock or saved design'), z.record(z.string(), z.any()).describe('Design object; see get_guide design')]);
const partSchema = z.object({ id: z.string(), part: z.string(), on: z.string().optional(), at: z.enum(['top', 'bottom', 'side']).optional(), count: num.optional(), angle: num.optional(), offset: num.optional(), fill: num.optional(), thrustLimit: num.optional() }).strict();
const designSchema = z.object({ name: z.string().min(1).max(60), description: z.string().optional(), parts: z.array(partSchema).min(1), stages: z.array(z.array(z.string())).optional(), fuelLines: z.array(z.tuple([z.string(), z.string()])).optional() }).strict();
const load = (s: Session, d: unknown): Design => {
  if (typeof d === 'string' && d.trim().startsWith('{')) { try { d = JSON.parse(d); } catch (e) { return fail(`design is not valid JSON: ${(e as Error).message}`); } }
  if (typeof d === 'string') { const n = d.toLowerCase(), f = s.designs.find((x) => x.name.toLowerCase() === n) ?? STOCK.find((x) => x.name.toLowerCase() === n); return f ?? fail(`No design '${d}'. Available: ${[...s.designs, ...STOCK].map((x) => x.name).join(', ')}.`); }
  const r = designSchema.safeParse(d);
  return r.success ? (r.data as Design) : fail('Invalid design: ' + r.error.issues.slice(0, 8).map((i) => `${i.path.join('.') || 'design'}: ${i.message}`).join('; '));
};
const reportOf = (d: Design, crew?: number, u?: Universe): Record<string, unknown> => {
  const { craft, stages, ...r } = check(d, crew);
  void craft;
  const rel = craft && u?.realism.failures ? { standard: reliability(craft.parts, 'standard'), high_grade: reliability(craft.parts, 'high') } : undefined, locked = craft && u?.campaign ? lockedParts(u, craft) : [];
  const eats = craft && u?.realism.lifeSupport && r.summary?.crewIncluded ? { life_support_days: total(craft, 'supplies') / (r.summary.crewIncluded * RATION * (1 - Math.max(0, ...craft.parts.map((p) => def(p).recycle ?? 0)))) } : {};
  if (locked.length) r.warnings.push('Locked parts: ' + locked.join(', '));
  return { ...r, ...eats, ...(rel ? { reliability: rel } : {}), stages: stages?.map((x) => ({ stage: x.stage, parts: x.parts, mass_start: x.massStart, mass_end: x.massEnd, twr_sea_level: x.twrAsl, twr_vac: x.twrVac, dv_vac: x.dvVac, dv_sea_level: x.dvAsl, burn_time: x.burnTime, isp_vac: x.ispVac })) };
};

const pilotPlan = (s: Session, v: Vessel, n: Omit<Node, 'id'>, addIt: boolean, extra: Record<string, unknown>): Record<string, unknown> => {
  const node = addIt ? placeNode(v, n) : n, need = nodeDv(n), bt = burnTime(v, need);
  return { ...extra, node, dv: need, eta: n.ut - s.sim.u.ut, burn_time: bt.t, dv_available: bt.available, ...(bt.ok ? {} : { warning: 'Not enough delta-v aboard for this burn.' }), added: addIt, trajectory: path(s, v, addIt ? v.nodes : [...v.nodes, { id: 0, ...n }]).filter((x) => (x.from_ut as number) >= Math.min(...v.nodes.map((q) => q.ut), n.ut) - 1e-6) };
};

export const TOOLS: Record<string, Tool> = {
  __proto__: null as never,
  list_missions: { desc: 'List available missions with difficulty tier, budget and time limit.', reads: true, input: z.object({}), run: () => ({ missions: MISSIONS.map((m) => ({ id: m.id, title: m.title, tier: m.tier, crewed: m.crewed, budget: m.budget, deadline: m.deadline, team: m.team, objectives: m.objectives.length })) }) },
  start_mission: {
    desc: 'Start a mission, discarding the current one. realism: classic (nominal world) or realistic (failures, weather, life support, radiation, load and engine limits, signal delay). assist sets which tools are allowed: manual, standard (default) or full. seed changes orbital phases of the star system.', roles: ['director'],
    input: z.object({ mission: z.string(), assist: z.enum(['manual', 'standard', 'full']).optional(), seed: num.int().optional(), realism: z.enum(['classic', 'realistic']).optional() }),
    run: (s, a) => {
      if (s.locked) fail(`This server is locked to mission '${s.sim.u.mission.id}'.`);
      if (!missionById(a.mission)) fail(`No mission '${a.mission}'. Missions: ${MISSIONS.map((m) => m.id).join(', ')}.`);
      s.start(a.mission, a.assist ?? 'standard', a.seed ?? 1, a.realism ?? 'classic');
      return TOOLS.get_briefing.run(s, {}, s.owner);
    },
  },
  get_briefing: {
    desc: 'Mission goal, objectives with points and completion, limits, hints, and resources used so far. Read this first.', reads: true, input: z.object({}),
    run: (s) => {
      const u = s.sim.u, m = u.mission, d = missionById(m.id)!, r = report(s.sim);
      return { mission: d.id, title: d.title, brief: d.brief, assist: m.assist, realism: r.realism, seed: m.seed, ut: u.ut, deadline_ut: m.deadline, budget: m.budget, budget_left: m.budget - (u.spent - u.recovered), par: d.objectives.length ? { net_cost: d.par.cost, time: d.par.time, note: 'efficiency points reach their maximum at or below these' } : undefined, objectives: r.objectives, hints: d.hints, data: Object.keys(m.vars).length ? m.vars : undefined, vessels: u.vessels.filter((v) => v.kind === 'craft').map((v) => ({ id: v.id, name: v.name, body: v.body, crew: crewOf(v) })), finished: m.finished, failed: m.failed ?? undefined, next: r.objectives.length && r.objectives.every((o) => o.done) ? 'All objectives are done: call finish_mission.' : 'get_guide overview explains the simulator.' };
    },
  },
  get_guide: { desc: 'Reference manual. Topics: ' + Object.keys(GUIDE).join(', ') + '.', reads: true, input: z.object({ topic: z.enum(Object.keys(GUIDE) as [string, ...string[]]).optional() }), run: (_, a) => GUIDE[a.topic ?? 'overview']() },
  get_body: {
    desc: 'Data for a star, planet or moon: gravity, atmosphere, orbit, sphere of influence, current position. Without body, lists the system. With latitude and longitude, also reports terrain height and slope there and the five gentlest landing sites within range degrees (default 3, up to 90).', reads: true,
    input: z.object({ body: z.string().optional(), latitude: num.min(-90).max(90).optional(), longitude: num.optional(), range: num.min(0.05).max(90).optional().describe('Search radius for flat ground and ore, degrees') }),
    run: (s, a) => {
      const { sys, ut } = s.sim.u;
      if (!a.body) return { bodies: sys.order.map((id) => { const b = sys.bodies[id]; return { id, kind: b.kind, orbits: b.parent, radius_km: km(b.radius), sma_km: b.orbit ? km(b.orbit.sma) : undefined, note: b.note }; }) };
      const b = bodyBy(s, a.body) ?? fail(`No body '${a.body}'. Bodies: ${sys.order.join(', ')}.`), o = b.orbit, g = b.mu / b.radius ** 2, d = a.latitude !== undefined && a.longitude !== undefined ? latLonDir(a.latitude, a.longitude) : null, p = bodyState(sys, b.id, ut).r;
      return {
        id: b.id, name: b.name, kind: b.kind, orbits: b.parent, moons: sys.children[b.id], note: b.note, mu: b.mu, radius: b.radius, surface_gravity: g, rotation_period: b.rotPeriod, soi_radius: Number.isFinite(b.soi) ? b.soi : null,
        highest_terrain: b.relief, has_ocean: b.ocean, landable: b.surface, science_multiplier: b.sci,
        atmosphere: b.atm ? { top: b.atm.height, surface_pressure: b.atm.p0, surface_pressure_atm: b.atm.p0 / 101325, scale_height: b.atm.scale, surface_density: air(b, 0).rho } : null,
        ...(o && Math.abs(b.rotPeriod - 2 * Math.PI * Math.sqrt(o.sma ** 3 / sys.bodies[b.parent!].mu)) < 1 ? { tidally_locked: true, longitude_facing_parent: latLon(b, scale(p, -1), ut).lon } : {}),
        ...(b.id === sys.star ? {} : { longitude_of_noon_now: latLon(b, scale(bodyAbs(sys, b.id, ut).r, -1), ut).lon }),
        low_orbit_speed: Math.sqrt(b.mu / (b.radius + (b.atm?.height ?? b.relief) + 10000)), escape_speed_surface: Math.sqrt((2 * b.mu) / b.radius), stationary_orbit_radius: Math.cbrt((b.mu * b.rotPeriod ** 2) / (4 * Math.PI ** 2)),
        orbit: o && { sma: o.sma, eccentricity: o.ecc, inclination: o.inc / DEG, lan: o.lan / DEG, arg_periapsis: o.argp / DEG, period: 2 * Math.PI * Math.sqrt(o.sma ** 3 / sys.bodies[b.parent!].mu), angle_now: (Math.atan2(p[1], p[0]) / DEG + 360) % 360, distance_now: len(p) },
        ...(d ? { terrain: { height: terrain(b, d), surface: surfaceHeight(b, d), water: b.ocean && terrain(b, d) < 0, slope: slope(b, d), ore_richness: `survey:${b.id}` in s.sim.u.flags ? richness(b, d) : 'unknown: survey this body from orbit first', ...(`survey:${b.id}` in s.sim.u.flags ? { richest_nearby: richest(b, a.latitude, a.longitude, a.range ?? 3) } : {}), gentlest_sites: flattest(b, a.latitude, a.longitude, a.range ?? 3, 5) } } : {}),
      };
    },
  },
  list_parts: {
    desc: 'Part catalogue. Give category (command, tank, engine, booster, structure, aero, thermal, recovery, landing, power, control, comms, science, docking, industry, crew) or part ids for full data; with neither, a one-line index.', reads: true,
    input: z.object({ category: z.string().optional(), parts: z.array(z.string()).optional() }),
    run: (s, a) => {
      const all = Object.values(PARTS).filter((p) => !p.hidden), cats = [...new Set(all.map((p) => p.cat))];
      if (a.parts) return { parts: a.parts.map((id: string) => (PARTS[id] ? info(PARTS[id]) : { id, error: 'unknown part' })) };
      if (!a.category) return all.map((p) => `${p.id} [${p.cat}] ${p.mass} kg, ${p.cost} funds, d${p.d}: ${p.desc}${p.engine ? `; ${p.engine.thrust / 1000} kN vac, isp ${p.engine.ispVac} vac / ${p.engine.ispAsl} sea level, ${p.engine.fuel}${p.res?.solid ? ` ${p.res.solid} kg` : ''}` : ''}${lockOf(s.sim.u, p.id) ? ` [locked: research ${lockOf(s.sim.u, p.id)}]` : ''}${p.torque && p.cat === 'command' ? `; torque ${p.torque / 1000} kN m` : ''}`).join('\n');
      const l = all.filter((p) => p.cat === a.category);
      return l.length ? { parts: l.map(info) } : fail(`No category '${a.category}'. Categories: ${cats.join(', ')}.`);
    },
  },
  list_designs: {
    desc: 'List stock and saved designs, or return one design in full (JSON you can edit) with name.', reads: true, input: z.object({ name: z.string().optional() }),
    run: (s, a) => {
      if (a.name) { const d = load(s, a.name); return { design: d, report: reportOf(d, undefined, s.sim.u) }; }
      return { designs: [...s.designs, ...STOCK].map((d) => { const r = check(d); return { name: d.name, description: d.description, mass: r.summary?.mass, cost: r.summary?.cost, dv: r.summary?.dvVacTotal, crew: r.summary?.crewCapacity }; }) };
    },
  },
  check_design: {
    desc: 'Validate a design and report mass, cost, stability and per-stage delta-v, thrust-to-weight and burn time. Free and unlimited. crew is the head count assumed for mass (90 kg each; default as in launch). Set save to keep it by name.', roles: [...E, 'navigator', 'pilot', 'scientist'], input: z.object({ design: designInput, crew: num.int().min(0).max(20).optional(), save: z.boolean().optional() }),
    run: (s, a) => {
      const d = load(s, a.design), r = reportOf(d, a.crew, s.sim.u);
      if (a.save && r.ok) { if (STOCK.some((x) => x.name.toLowerCase() === d.name.toLowerCase())) fail(`'${d.name}' is a stock design name; choose another name.`); s.designs = [d, ...s.designs.filter((x) => x.name !== d.name)]; }
      return { ...r, saved: !!a.save && r.ok };
    },
  },
  launch: {
    desc: 'Build a design and place it on the launch pad at latitude 0, longitude 0 (engines off; fire the first stage to go). crew is a head count or list of names; default fills no seats for vessels with a probe core, otherwise one seat.', roles: E,
    input: z.object({ design: designInput, crew: z.union([num.int().min(0), z.array(z.string())]).optional(), name: z.string().max(60).optional(), quality: z.enum(['standard', 'high']).optional().describe('high: parts cost 40% more and fail a quarter as often') }),
    run: (s, a) => {
      const u = s.sim.u, d = load(s, a.design), c = check(d), grade = (a.quality ?? 'standard') as Grade;
      if (!c.ok || !c.craft) return fail('Design rejected: ' + c.errors.join(' '));
      if (u.vessels.some((v) => v.ground && v.launched === null)) fail(`The pad is occupied by ${u.vessels.find((v) => v.ground && v.launched === null)!.id}. Launch it or recover_vessel it first.`);
      const locked = lockedParts(u, c.craft); if (locked.length) fail(`Locked parts: ${locked.join(', ')}. See the research tool.`);
      const cost = costOf(c.craft) * GRADES[grade].cost, left = u.mission.budget - (u.spent - u.recovered);
      if (cost > left) fail(`${d.name} costs ${cost.toFixed(0)} but only ${left.toFixed(0)} funds remain.`);
      const free = Object.values(u.crew).filter((x) => x.status === 'available' || x.status === 'recovered').map((x) => x.name), seatN = c.summary!.crewCapacity;
      const crew = Array.isArray(a.crew) ? a.crew : free.slice(0, a.crew ?? (c.summary!.uncrewedControl ? 0 : Math.min(1, seatN)));
      if (new Set(crew).size !== crew.length) fail('Each crew member can be named only once.');
      for (const n of crew) if (!free.includes(n)) fail(`${n} is not available. Available crew: ${free.join(', ')}.`);
      if (crew.length > seatN) fail(`${crew.length} crew but only ${seatN} seats.`);
      if (!crew.length && !c.summary!.uncrewedControl) fail('This vessel has no probe core, so it needs at least one crew member.');
      const base = a.name ?? d.name; let title = base;
      for (let i = 2; u.vessels.some((x) => x.name.toLowerCase() === title.toLowerCase()); i++) title = `${base} ${i}`;
      const v = s.sim.launch(c.craft, title, crew, cost, grade);
      return { vessel: v.id, name: v.name, cost, budget_left: left - cost, crew: crew.map((n: string) => `${n} (${u.crew[n].role})`), ...(u.realism.winds ? { wind_aloft: jet(s) } : {}), stages: v.stages, warnings: c.warnings, next: 'Set attitude and throttle then stage, or upload_program, then advance.' };
    },
  },
  get_status: {
    desc: 'Full flight state of a vessel: position, orbit, attitude, delta-v, resources, power, link, target. Without vessel, a summary of all vessels.', reads: true, input: z.object({ vessel: vessel.optional() }),
    run: (s, a) => (a.vessel === undefined && s.sim.u.vessels.filter((v) => v.kind === 'craft').length !== 1 ? { ut: s.sim.u.ut, vessels: s.sim.u.vessels.filter((v) => v.kind === 'craft').map((v) => brief(s, v)), debris: s.sim.u.vessels.filter((v) => v.kind === 'debris').length } : status(s, pick(s, a.vessel))),
  },
  get_parts: {
    desc: 'Parts of a vessel with state (fuel, temperature, deployed, running), remaining stages with delta-v, and docking ports.', reads: true, input: z.object({ vessel: vessel.optional() }),
    run: (s, a) => {
      const v = pick(s, a.vessel), t = topo(v);
      return { parts: v.parts.map((p) => { const d = def(p), r = Object.entries(p.res).filter(([, x]) => x! > 0).map(([k, x]) => `${k} ${x!.toFixed(1)}`).join(', '); return `${p.id}: ${p.def}${r ? ' [' + r + ']' : ''}${d.engine || d.gen?.fuel || d.drill || d.refine ? (p.on ? ' ON' : ' off') : ''}${d.chute ? ' ' + (p.dep ? ['', 'semi-open', 'open', 'cut'][p.dep] : p.used ? 'armed' : 'packed') : d.deploys ? (p.dep ? ' deployed' : ' stowed') : ''}${p.crew.length ? ' crew: ' + p.crew.join(', ') : ''}${known(p) && seen(s, v) ? ` FAULT: ${p.fault}` : ''}${v.strict && d.engine?.ignitions && d.engine.ignitions < 99 ? ` ignitions ${p.starts ?? 0}/${d.engine.ignitions}` : ''}${p.data.length ? ` data: ${p.data.length}` : ''}${p.temp > 500 ? ` ${p.temp.toFixed(0)} K` : ''}${d.port ? (p.dock ? ` docked to ${p.dock.name}` : t.kids.get(p.id)!.length && p.at !== 'root' ? '' : ' free port') : ''}`; }), stages: v.stages, stage_dv: analyse(v, true).map((x) => ({ parts: x.parts, dv_vac: x.dvVac, burn_time: x.burnTime, twr_vac: x.twrVac })) };
    },
  },
  get_trajectory: {
    desc: 'Predicted path as successive orbits through each sphere of influence, including planned nodes, encounters, entry and impact. With target_body, also the closest approach to it.', reads: true, input: z.object({ vessel: vessel.optional(), target_body: z.string().optional(), revolutions: num.int().min(1).max(50).optional().describe('How many revolutions to search for encounters (default 3)') }),
    run: (s, a) => {
      const v = pick(s, a.vessel), u = s.sim.u;
      if (v.ground) return { note: `${v.name} is on the surface of ${v.body}.` };
      const out: Record<string, unknown> = { ut: u.ut, trajectory: path(s, v, v.nodes, a.revolutions ?? 3), nodes: v.nodes };
      if (a.target_body) { const b = bodyBy(s, a.target_body) ?? fail(`No body '${a.target_body}'.`); if (!b.parent) fail('The star has no approach distance.'); const last = v.nodes.length ? v.nodes[v.nodes.length - 1].ut : u.ut, r = b.id === v.body ? fail(`Already in the sphere of influence of ${b.name}.`) : assess(u, conicOf(u, v), v.nodes, { ut: last + 5.001, prograde: 0, normal: 0, radial: 0 }, { body: b.id }); out.approach = r.patch ? { enters: b.id, periapsis_km: km(r.patch.o.pe - b.radius), ut: r.patch.conic.t } : { misses_by_km: Number.isFinite(r.miss) ? km(r.miss) : null, soi_radius_km: km(b.soi) }; }
      return out;
    },
  },
  predict_link: {
    desc: 'Radio contact periods for a vessel over the coming time (default one day), assuming no manoeuvres, with the relay used and the share in sunlight. With latitude and longitude (and body), answers for that landing site with this vessel\'s antennas instead.', reads: true, assist: 'standard',
    input: z.object({ vessel: vessel.optional(), duration: num.positive().max(1e8).optional(), body: z.string().optional(), latitude: num.min(-90).max(90).optional(), longitude: num.optional() }),
    run: (s, a) => {
      const v = pick(s, a.vessel), u = s.sim.u, b = a.body ? bodyBy(s, a.body) ?? fail(`No body '${a.body}'.`) : bodyOf(u, v);
      if ((a.latitude === undefined) !== (a.longitude === undefined)) fail('Give both latitude and longitude.');
      const f = forecast(s.sim, v, a.duration ?? 21549, a.latitude === undefined ? undefined : { body: b.id, lat: a.latitude, lon: a.longitude });
      return { now: u.ut, valid_until: f.until, contact_fraction: f.contact, windows: f.windows.slice(0, 20), ...(f.windows.length > 20 ? { more: f.windows.length - 20 } : {}) };
    },
  },
  predict_landing: {
    desc: 'Rehearse the descent with full physics and no further commands: the vessel holds surface_retrograde with parachutes armed, as after an entry burn. Returns landing point, peak load and heating. drop_stages (default true) first separates everything below decouplers. With after_nodes, planned burns are applied first. With with_program, the uploaded program flies the descent instead. Does not change the simulation.', reads: true, assist: 'standard',
    input: z.object({ vessel: vessel.optional(), drop_stages: z.boolean().optional(), after_nodes: z.boolean().optional(), with_program: z.boolean().optional() }),
    run: (s, a) => {
      const v = pick(s, a.vessel); if (a.with_program && (!v.prog || v.prog.done)) fail('No program is running; upload_program first.'); if (v.ground) fail(`${v.name} is already on the surface.`);
      let x = v; const wait = a.after_nodes && v.nodes.length ? afterNodes(s, v) : null;
      if (wait) { if (wait.body !== v.body) fail('The last node lies in another sphere of influence.'); x = { ...v, r: wait.r, v: wait.v }; }
      const r = s.sim.rehearse(x, a.drop_stages !== false, 3e6, wait?.t, a.with_program === true);
      return { result: r.ended, ut: r.ut, ...(r.lat === undefined ? {} : { latitude: r.lat, longitude: r.lon, biome: r.biome }), detail: r.touchdown, ...(r.crew ? { crew: r.crew } : {}), max_g: r.maxG, max_q: r.maxQ, hottest_fraction_of_limit: r.hottest, ablator_left: r.ablator };
    },
  },
  set_controls: {
    desc: 'Set throttle (0-1), attitude mode, and RCS. Attitude modes: ' + MODES.join(', ') + '. pitch and heading (deg) select pitch_heading. Replaces any running program or autopilot.', roles: F,
    input: z.object({ vessel: vessel.optional(), throttle: num.min(0).max(1).optional(), attitude: z.enum(MODES).optional(), pitch: num.min(-90).max(90).optional(), heading: num.optional(), rcs: z.boolean().optional() }),
    run: (s, a) => {
      const v = command(s, a.vessel), u = s.sim.u, notes: string[] = [];
      if (a.pitch !== undefined || a.heading !== undefined || a.attitude === 'pitch_heading') {
        if (a.attitude && a.attitude !== 'pitch_heading') fail('Give either an attitude mode or pitch/heading, not both.');
        const now = v.att?.mode === 'pitch_heading' ? v.att : pitchHeading(v.r, noseOf(v));
        setAttitude(v, 'pitch_heading', { pitch: a.pitch ?? now.pitch, heading: a.heading ?? now.heading });
      } else if (a.attitude) {
        if (/target|dock/.test(a.attitude) && !v.target) fail(`'${a.attitude}' needs a target; call set_target first.`);
        if (a.attitude === 'dock' && !v.target?.port) fail("'dock' needs a target port; call set_target with port.");
        if (a.attitude === 'node') {
          const n = v.nodes[0] ?? fail('No node planned.'), b = bodyOf(u, v), st = kepler(b.mu, v.r, v.v, n.ut - u.ut), P = norm(st.v), H = norm(orbitInfo(b.mu, st.r, st.v).h), R: V3 = [P[1] * H[2] - P[2] * H[1], P[2] * H[0] - P[0] * H[2], P[0] * H[1] - P[1] * H[0]];
          setAttitude(v, 'node', { vec: norm(add(add(scale(P, n.prograde), scale(H, n.normal)), scale(R, n.radial))) });
        } else setAttitude(v, a.attitude, a.attitude === 'hold' ? { vec: noseOf(v) } : {});
      }
      if (v.ap) { notes.push(`Autopilot ${v.ap.kind} cancelled.`); v.ap = null; v.throttle = 0; }
      if (v.prog && !v.prog.done) { notes.push(`Program stopped${v.prog.src.triggers?.length ? `, and its ${v.prog.src.triggers.length} trigger(s) with it: ${v.prog.src.triggers.map((t) => `${t.when} -> ${[t.do].flat().join('+')}`).join('; ')}. Upload again if parachutes or other safety actions depended on them` : ''}.`); v.prog.done = true; }
      if (a.throttle !== undefined) v.throttle = a.throttle;
      if (a.rcs !== undefined) v.rcs = a.rcs;
      if (a.throttle && !topo(v).engines.some((e) => e.on)) notes.push('No engine is ignited yet: fire a stage.');
      s.sim.touch(v);
      return { throttle: v.throttle, attitude: v.att?.mode ?? 'free', rcs: v.rcs, notes: notes.length ? notes : undefined };
    },
  },
  stage: { desc: 'Fire the next stage.', roles: F, input: z.object({ vessel: vessel.optional() }), run: (s, a) => { const v = command(s, a.vessel); if (!v.stages.length) fail('No stages left.'); return { result: fireStage(s.sim, v), next_stage: v.stages[0] ?? null, vessels: s.sim.u.vessels.filter((x) => x.kind === 'craft').map((x) => `${x.id} ${x.name}`) }; } },
  part_action: {
    desc: "Operate parts. Actions: legs_down, legs_up, solar_open, solar_close, antennas, chutes (arm all, or only part), cut_chutes, rcs_on, rcs_off, self_right; with part: reset (power cycle a failed antenna, panel, wheel or instrument; one try), activate, shutdown (engine, fuel cell, drill, refinery), deploy, retract, separate (decoupler), undock (port), limit (with value 0-1).", roles: [...F, 'engineer'],
    input: z.object({ vessel: vessel.optional(), action: z.string(), part: z.string().optional(), value: num.optional() }),
    run: (s, a) => {
      const v = a.action === 'antennas' ? pick(s, a.vessel) : command(s, a.vessel), ps = a.part ? v.parts.filter((p) => p.id === a.part || p.id.startsWith(a.part + '#')) : [];
      const need = (f: (p: (typeof ps)[number]) => unknown, what: string): typeof ps => { if (!a.part) fail(`${a.action} needs part.`); const l = ps.filter(f); return l.length ? l : fail(ps.length ? `'${a.part}' is not ${what}.` : `No part '${a.part}' on ${v.name}.`); };
      switch (a.action) {
        case 'activate': for (const p of need((q) => { const d = def(q); return d.engine || d.gen?.fuel || d.drill || d.refine; }, 'an engine, fuel cell, drill or refinery')) { if (def(p).drill && !p.dep) { p.dep = 1; v.rev++; } act(s.sim, v, 'activate:' + p.id); } break;
        case 'shutdown': for (const p of need((q) => { const d = def(q); return (d.engine && d.engine.fuel !== 'solid') || d.gen?.fuel || d.drill || d.refine; }, 'something that can be shut down')) p.on = false; break;
        case 'deploy': case 'retract': for (const p of need((q) => def(q).deploys, 'deployable')) p.dep = a.action === 'deploy' ? 1 : 0; v.rev++; break;
        case 'reset': return { result: need(known, 'a part with a known fault').map((p) => resetPart(s.sim, v, p)).join(' ') };
        case 'separate': separate(s.sim, v, need((q) => def(q).decouple, 'a decoupler or fairing')[0]); break;
        case 'limit': if (!(a.value >= 0 && a.value <= 1)) fail('limit needs value from 0 to 1.'); for (const p of need((q) => def(q).engine && !(def(q).engine!.fuel === 'solid' && q.on), 'an engine whose thrust can be limited (a burning solid motor cannot)')) p.limit = a.value; break;
        case 'undock': {
          const docked = v.parts.filter((p) => p.dock), p = docked.find((q) => !a.part || q.id === a.part || q.dock!.other === a.part) ?? fail(`No docked port${a.part ? ` '${a.part}'` : ''} on ${v.name}. Docked ports: ${docked.map((q) => q.id).join(', ') || 'none'}.`), n = undock(s.sim, v, p.id);
          return { result: `Undocked. Vessels are now ${v.id} (${v.name}) and ${n.id} (${n.name}), drifting apart slowly.` };
        }
        case 'self_right': {
          const g = v.ground;
          if (!g?.tipped) return fail(`${v.name} is not tipped over.`);
          const torque = v.parts.reduce((x, p) => x + (def(p).torque ?? 0), 0), b = bodyOf(s.sim.u, v), need1 = (massProps(v).m * b.mu * topo(v).maxR) / dot(v.r, v.r);
          if (torque < need1) fail(`Reaction wheels give ${(torque / 1000).toFixed(1)} kN m but ${(need1 / 1000).toFixed(1)} is needed to stand up.`);
          g.tipped = false; g.rad += massProps(v).com[2] - topo(v).bottomZ - topo(v).maxR; s.sim.level(v); break;
        }
        default: if (a.action === 'chutes' && a.part) { for (const p of need((q) => def(q).chute && q.dep === 0, 'a packed parachute')) { p.used = true; v.rev++; } break; }
          if (!['legs_down', 'legs_up', 'solar_open', 'solar_close', 'antennas', 'chutes', 'cut_chutes', 'rcs_on', 'rcs_off'].includes(a.action)) fail(`Unknown action '${a.action}'. Actions: legs_down, legs_up, solar_open, solar_close, antennas, chutes, cut_chutes, rcs_on, rcs_off, self_right; with part: reset (power cycle a failed antenna, panel, wheel or instrument; one try), activate, shutdown, deploy, retract, separate, undock, limit.`); act(s.sim, v, a.action);
      }
      s.sim.touch(v);
      return { result: `${a.action}${a.part ? ' ' + a.part : ''} done.` };
    },
  },
  translate: {
    desc: 'Change velocity with RCS along vessel axes, m/s: forward (nose), right, up. Needs RCS thrusters, monopropellant and rcs on; takes effect during advance.', roles: F,
    input: z.object({ vessel: vessel.optional(), forward: num.min(-50).max(50).optional(), right: num.min(-50).max(50).optional(), up: num.min(-50).max(50).optional() }),
    run: (s, a) => { const v = command(s, a.vessel), n = v.parts.filter((p) => def(p).rcs).length; if (!n) fail(`${v.name} has no RCS thrusters.`); if (total(v, 'mono') <= 0) fail('No monopropellant left.'); if (v.ground) fail('RCS translation is for vessels in flight.'); v.rcs = true; v.push = [a.right ?? 0, a.up ?? 0, a.forward ?? 0]; s.sim.touch(v); return { queued: { forward: a.forward ?? 0, right: a.right ?? 0, up: a.up ?? 0 }, seconds: (len(v.push) * massProps(v).m) / (n * 500), mono: total(v, 'mono') }; },
  },
  set_target: {
    desc: 'Set the target vessel or body for target attitudes, telemetry, rendezvous and docking. port selects a docking port on a target vessel (default: its first free one). Omit target to clear.', roles: N,
    input: z.object({ vessel: vessel.optional(), target: z.string().optional(), port: z.string().optional() }),
    run: (s, a) => {
      const p = pick(s, a.vessel), v = p.ap || (p.att && /target|dock/.test(p.att.mode)) ? command(s, a.vessel) : p, u = s.sim.u;
      if (!a.target) { v.target = null; return { target: null }; }
      const b = bodyBy(s, a.target), o = s.sim.find(a.target);
      if (o === v) fail('A vessel cannot target itself.');
      if (o) { const free = o.parts.filter((p) => def(p).port && !p.dock && !o.parts.some((q) => q.dock?.other === p.id)), port = a.port ?? free[0]?.id; if (a.port && !free.some((p) => p.id === a.port)) fail(`No free port '${a.port}' on ${o.name}. Free ports: ${free.map((p) => p.id).join(', ') || 'none'}.`); v.target = { kind: 'vessel', id: o.id, port }; }
      else if (b) v.target = { kind: 'body', id: b.id }; else fail(`No vessel or body '${a.target}'.`);
      return { target: v.target, distance: len(relTarget(u, v)!.r) };
    },
  },
  upload_program: {
    desc: 'Upload a flight program (phases with throttle/steering expressions and end conditions, plus triggers) that runs every tick, even without a radio link. See get_guide programs. Omit program to clear. Nothing happens until advance.', roles: F,
    input: z.object({ vessel: vessel.optional(), program: z.union([z.record(z.string(), z.any()), z.string()]).optional() }),
    run: (s, a) => {
      const v = command(s, a.vessel);
      let p = a.program;
      if (typeof p === 'string') { try { p = JSON.parse(p); } catch (e) { fail(`program is not valid JSON: ${(e as Error).message}`); } }
      if (!p) { v.prog = null; return { program: null, note: `Throttle stays at ${v.throttle}.` }; }
      const errs = lint(p as Program, v, s.sim.u.mission.assist);
      if (errs.length) fail('Program rejected:\n- ' + errs.slice(0, 12).join('\n- '));
      if (v.ap) { v.ap = null; v.throttle = 0; }
      v.prog = { src: p as Program, phase: 0, tPhase: -1, fired: ((p as Program).triggers ?? []).map(() => -1), vars: {}, done: false }; s.sim.touch(v);
      return { accepted: true, phases: (p as Program).phases.map((x, i) => x.name ?? `phase ${i}`), triggers: (p as Program).triggers?.length ?? 0, next: 'advance to run it' };
    },
  },
  advance: {
    desc: "Move simulated time forward for ALL vessels: by seconds, and/or until an expression on the chosen vessel becomes true (for example 'altitude > 70000', 'eta_periapsis < 60', 'landed == 1'). Stops early on important events unless stop_on is 'failures' or 'none'. samples returns about that many telemetry rows, spread over the time actually flown.", roles: F,
    input: z.object({ seconds: num.positive().optional().describe('Duration, or maximum when until is given (default 1 day with until)'), until: z.string().optional(), vessel: vessel.optional(), stop_on: z.enum(['all', 'failures', 'none']).optional(), samples: num.int().min(1).max(60).optional(), fields: z.array(z.string()).max(12).optional().describe('Variables to sample') }),
    run: (s, a) => {
      const u = s.sim.u, list = u.vessels.filter((v) => v.kind === 'craft');
      if (a.seconds === undefined && !a.until) fail('Give seconds, until, or both.');
      if (a.seconds > 3e8) fail('seconds is limited to 3e8 per call.');
      // Waiting for a date needs no vessel.
      const date = !list.length && /^\s*ut\s*>=?\s*([\d.e+]+)\s*$/i.exec(a.until ?? ''); if (date) { a.seconds = Math.min(a.seconds ?? 3e8, Number(date[1]) - u.ut); a.until = undefined; if (!(a.seconds > 0)) fail('That time has passed.'); }
      const v = a.vessel !== undefined || a.until || a.samples ? pick(s, a.vessel) : list.length === 1 ? list[0] : undefined;
      if (a.until) { for (const n of compile(a.until).names) if (!(n in VARS) && !(v?.prog && n in v.prog.vars)) fail(`Unknown variable '${n}'. Variables: ${Object.keys(VARS).join(', ')}.`); }
      const fields: string[] = a.fields ?? ['altitude', 'surface_speed', 'vertical_speed', 'pitch', 'q', 'apoapsis', 'periapsis'];
      for (const f of fields) if (!(f in VARS)) fail(`Unknown field '${f}'. Fields: ${Object.keys(VARS).join(', ')}.`);
      s.sim.onSample = (row, x) => { for (const f of fields) row[f] = VARS[f][1](u, x); };
      const r = s.sim.advance(a.seconds ?? 86400, { until: a.until, vessel: v, stop: a.stop_on, samples: a.samples }), ev = r.events.filter((e) => e.type !== 'program' || r.events.length < 25);
      return {
        reason: r.reason, ut: r.to, elapsed: r.to - r.from, events: (ev.length > 40 ? [...ev.slice(0, 10), { ut: 0, type: 'omitted', msg: `${ev.length - 40} events omitted; see get_events` }, ...ev.slice(-30)] : ev).map((e) => `[${e.ut.toFixed(1)}] ${e.type}: ${e.msg}`),
        ...(r.samples.length ? { samples: [['ut', ...fields].join(','), ...r.samples.map((x) => ['ut', ...fields].map((f) => (!Number.isFinite(x[f]) ? '' : f === 'ut' ? +x[f].toFixed(1) : +x[f].toPrecision(5))).join(','))] } : {}),
        ...(v ? (u.vessels.includes(v) ? { vessel: brief(s, v) } : { vessel: `${v.id} no longer exists` }) : { vessels: u.vessels.filter((x) => x.kind === 'craft').map((x) => brief(s, x)) }),
      };
    },
  },
  add_node: {
    desc: 'Plan an impulsive burn at universal time ut (or eta seconds from now) with prograde, normal and radial (outward) delta-v in m/s. Returns the predicted trajectory.', roles: N,
    input: z.object({ vessel: vessel.optional(), ut: num.optional(), eta: num.optional(), prograde: num.optional(), normal: num.optional(), radial: num.optional() }),
    run: (s, a) => { const v = pick(s, a.vessel), u = s.sim.u, ut = a.ut ?? (a.eta !== undefined ? u.ut + a.eta : fail('Give ut or eta.')); closed(v); soon(s, ut, 'ut'); if (ut <= u.ut) fail(`ut ${ut} is in the past; now is ${u.ut.toFixed(1)}.`); return pilotPlan(s, v, { ut, prograde: a.prograde ?? 0, normal: a.normal ?? 0, radial: a.radial ?? 0 }, true, {}); },
  },
  remove_nodes: { desc: 'Remove one node by id, or all nodes.', roles: N, input: z.object({ vessel: vessel.optional(), id: num.optional() }), run: (s, a) => { const armed = pick(s, a.vessel).ap?.kind === 'node', v = armed ? command(s, a.vessel) : pick(s, a.vessel), n = v.nodes.length; if (armed && !['director', 'pilot'].includes(s.role)) fail('A burn is armed on this vessel; only the pilot or director may cancel it.'); v.nodes = a.id === undefined ? [] : v.nodes.filter((x) => x.id !== a.id); if (v.ap?.kind === 'node') { v.ap = null; v.throttle = 0; } return { removed: n - v.nodes.length, nodes: v.nodes }; } },
  execute_node: {
    desc: 'Arm automatic execution of the next node: points the vessel, burns centred on the node time, stages when needed. Then call advance.', assist: 'standard', roles: F, input: z.object({ vessel: vessel.optional(), autostage: z.boolean().optional() }),
    run: (s, a) => { const v = command(s, a.vessel); if (!v.nodes.length) fail('No node planned.'); if (v.ground) fail('Vessel is on the surface.'); if (!topo(v).engines.some((e) => e.on) && a.autostage === false) fail('No engine is ignited.'); if (v.prog && !v.prog.done) v.prog.done = true; const bt = burnTime(v, nodeDv(v.nodes[0])), msg = startNode(s.sim, v); if (a.autostage === false) v.ap!.autoStage = false; return { armed: msg, ...(bt.ok ? {} : { warning: `Needs ${nodeDv(v.nodes[0]).toFixed(0)} m/s but only ${bt.available.toFixed(0)} m/s is aboard.` }), next: 'advance; it stops when the burn completes' }; },
  },
  plan_transfer: {
    desc: 'Find an efficient transfer burn from the current closed orbit to a moon, a sibling planet or moon, or back to the parent body, arriving at the given periapsis altitude. Adds the node unless add is false.', assist: 'standard', roles: N,
    input: z.object({ vessel: vessel.optional(), target: z.string(), periapsis: num.describe('Arrival periapsis altitude, m'), after_ut: num.optional(), max_wait: num.positive().optional().describe('Search window length, s'), add: z.boolean().optional() }),
    run: (s, a) => {
      const v = pick(s, a.vessel); closed(v);
      if (v.nodes.length) fail('Remove existing nodes first (remove_nodes); the search starts from the current orbit.');
      if (!bodyBy(s, a.target) && s.sim.find(a.target)) fail(`'${a.target}' is a vessel: use set_target and plan_rendezvous.`);
      const p = planTransfer(s.sim.u, v, (bodyBy(s, a.target) ?? fail(`No body '${a.target}'.`)).id, a.periapsis, { after: a.after_ut === undefined ? undefined : soon(s, a.after_ut, 'after_ut'), maxWait: a.max_wait, before: s.sim.u.mission.deadline || undefined });
      if (typeof p === 'string') return fail(p);
      const { node, dv, predicted, ...rest } = p; void dv;
      return pilotPlan(s, v, node, a.add !== false, { ...rest, ...(s.sim.u.mission.deadline && rest.arrives > s.sim.u.mission.deadline ? { warning: `Arrives after the mission deadline (UT ${s.sim.u.mission.deadline}).` } : {}), predicted_arrival: predicted ? { periapsis_km: km(predicted.periapsis), inclination: predicted.inclination, ...(predicted.inclination > 90 ? { note: 'arrives retrograde; run optimize_node with inclination 0 for a prograde arrival' } : {}) } : 'no encounter predicted; refine with optimize_node' });
    },
  },
  plan_maneuver: {
    desc: "Compute a single burn that changes the current orbit (after any planned nodes). kind: circularize, set_apoapsis, set_periapsis (value: altitude m), set_period (s), set_inclination (deg), match_plane (with the target). at: apoapsis, periapsis, now, altitude:<m>, ut:<s>; plane changes choose the best crossing themselves.", assist: 'standard', roles: N,
    input: z.object({ vessel: vessel.optional(), kind: z.enum(['circularize', 'set_apoapsis', 'set_periapsis', 'set_inclination', 'match_plane', 'set_period']), at: z.string().optional(), value: num.optional(), add: z.boolean().optional() }),
    run: (s, a) => { const v = pick(s, a.vessel); closed(v); const at = a.at ?? (a.kind === 'set_apoapsis' ? 'periapsis' : a.kind === 'set_periapsis' ? 'apoapsis' : 'now'), n = planManeuver(s.sim.u, v, afterNodes(s, v), a.kind, at, a.value); return typeof n === 'string' ? fail(n) : pilotPlan(s, v, n, a.add !== false, {}); },
  },
  plan_rendezvous: {
    desc: 'Plan the first burn of a cheap two-burn intercept with the target vessel in the same sphere of influence. The second burn (matching speed) is made at arrival.', assist: 'standard', roles: N, input: z.object({ vessel: vessel.optional(), within: num.positive().optional().describe('Latest arrival, s from now'), add: z.boolean().optional() }),
    run: (s, a) => {
      const v = pick(s, a.vessel), u = s.sim.u; closed(v);
      const o = v.target?.kind === 'vessel' ? u.vessels.find((x) => x.id === v.target!.id)! : fail('Target a vessel first with set_target.');
      if (o.body !== v.body) fail(`${o.name} is near ${o.body}, not ${v.body}.`);
      if (o.ground) fail(`${o.name} is on the surface; land near it instead.`);
      if (v.nodes.length) fail('Remove existing nodes first.');
      const p = planIntercept(u, v, o, a.within); if (!p) return fail(`No intercept found${a.within ? ` arriving within ${a.within} s; allow more time` : ''}. The target must be in a closed orbit and the transfer must stay clear of the surface.`);
      const c = nodeVector(bodyOf(u, v).mu, v.r, v.v, u.ut, p.node), pass = closestApproach(u, v, o, (p.arrive - p.node.ut) * 1.3, { body: v.body, t: p.node.ut, r: c.r, v: add(c.v, c.dv) });
      return pilotPlan(s, v, p.node, a.add !== false, { arrival_ut: p.arrive, match_speed_dv: p.dv2, ...((e) => (e.type === 'air' || e.type === 'impact' ? { warning: `The target meets ${o.body} at UT ${e.t.toFixed(0)}. Use within for an earlier arrival.` } : {}))(nextEvent(u.sys, conicOf(u, o), true)), predicted_miss: pass.dist, note: 'A real burn misses by more; read target.closest_approach in get_status afterwards.' });
    },
  },
  optimize_node: {
    desc: 'Adjust a node numerically so the trajectory reaches a body with the wanted periapsis (and optionally apoapsis, period or inclination there). Starts from an existing node (default: the last) or from a zero burn at start_ut. Good for mid-course corrections.', assist: 'standard', roles: N,
    input: z.object({ vessel: vessel.optional(), body: z.string(), periapsis: num.optional(), apoapsis: num.optional(), inclination: num.optional(), period: num.optional(), node: num.optional().describe('Id of the node to adjust'), start_ut: num.optional().describe('Begin from a zero burn at this time'), fix_time: z.boolean().optional().describe('Keep the burn time fixed') }),
    run: (s, a) => {
      const v = pick(s, a.vessel), u = s.sim.u; closed(v);
      const b = bodyBy(s, a.body) ?? fail(`No body '${a.body}'.`);
      if (a.periapsis === undefined && a.apoapsis === undefined && a.inclination === undefined && a.period === undefined) fail('Give at least one of periapsis, apoapsis, inclination, period.');
      let start: Omit<Node, 'id'>, before = v.nodes;
      if (a.start_ut !== undefined) { soon(s, a.start_ut, 'start_ut'); if (a.start_ut < u.ut + 10) fail('start_ut must be in the future.'); start = { ut: a.start_ut, prograde: 0, normal: 0, radial: 0 }; before = v.nodes.filter((n) => n.ut < a.start_ut); }
      else { const n = (a.node === undefined ? v.nodes[v.nodes.length - 1] : v.nodes.find((x) => x.id === a.node)) ?? fail('No node to optimise: call add_node or plan_transfer first, or give start_ut to begin from a zero burn. (node is a node id.)'); start = { ut: n.ut, prograde: n.prograde, normal: n.normal, radial: n.radial }; before = v.nodes.filter((x) => x.ut < n.ut); }
      const zero = nodeDv(start) === 0, r = optimise(u, conicOf(u, v), before, start, { body: b.id, periapsis: a.periapsis, apoapsis: a.apoapsis, inclination: a.inclination, period: a.period }, { fixTime: a.fix_time ?? zero, iters: 110, dvScale: zero ? 5 : undefined });
      const later = v.nodes.filter((x) => !before.includes(x) && x.ut > start.ut && Math.abs(x.ut - start.ut) > 1e-6);
      v.nodes = [...before, ...later]; const placed = placeNode(v, r.node);
      const need = nodeDv(r.node), av = burnTime(v, need);
      return { node: placed, dv: need, ...(later.length ? { later_nodes_kept: later.length } : {}), dv_available: av.available, reached: !!r.patch, ...(r.patch && a.inclination !== undefined && Math.abs(r.patch.o.inc / DEG - a.inclination) > 0.5 ? { note: `The requested inclination of ${a.inclination} deg was not reached from here.` } : {}), ...(r.patch ? { periapsis_km: km(r.patch.o.pe - b.radius), inclination: r.patch.o.inc / DEG, arrival_ut: r.patch.conic.t } : { misses_by_km: Number.isFinite(r.miss) ? km(r.miss) : null, note: 'Goal body not reached. Try another start time or a better initial node.' }), trajectory: path(s, v) };
    },
  },
  autopilot: {
    desc: "Engage an autopilot, then advance. mode: ascent (altitude m, inclination deg), land (optional latitude, longitude; deorbits first), rendezvous (to within 90 m of the target vessel), match (cancel velocity relative to target), dock (needs RCS and target port), off.", assist: 'full', roles: F,
    input: z.object({ vessel: vessel.optional(), mode: z.enum(['ascent', 'land', 'rendezvous', 'match', 'dock', 'off']), altitude: num.positive().optional(), inclination: num.min(0).max(180).optional(), latitude: num.min(-90).max(90).optional(), longitude: num.min(-180).max(180).optional(), within: num.positive().optional().describe('rendezvous: latest arrival, s from now') }),
    run: (s, a) => {
      const v = command(s, a.vessel), u = s.sim.u, b = bodyOf(u, v);
      if (a.mode === 'off') { v.ap = null; v.throttle = 0; return { autopilot: 'off' }; }
      const ap: Autopilot = { kind: a.mode, phase: 'start', data: {}, autoStage: true };
      if (a.mode === 'ascent') {
        if (v.ground?.tipped) fail(`${v.name} is tipped over and cannot take off; try part_action self_right.`);
        if (!v.ground && altitude(u, v) > (b.atm?.height ?? b.relief) * 0.5) fail('Ascent starts from the surface.');
        const alt = a.altitude ?? (b.atm ? b.atm.height + 15000 : b.relief + 10000), low = b.atm ? b.atm.height + 2000 : b.relief * 0.5;
        if (alt < low) fail(`altitude must exceed ${low} m at ${b.name}.`);
        if (Math.abs(s.sim.where(v).lat) > (a.inclination ?? 180) + 0.01) fail('Inclination cannot be below the launch latitude.');
        ap.phase = 'climb'; ap.data = { apo: alt, inc: (a.inclination ?? Math.abs(s.sim.where(v).lat)) * DEG };
      } else if (v.ground) fail('Vessel is on the surface.');
      if (a.mode === 'land') { if (!b.surface) fail(`${b.name} has no surface.`); if (orbitOf(u, v).ecc >= 1 && orbitOf(u, v).pe > b.radius + (b.atm?.height ?? 0)) fail('Capture into orbit first.'); ap.data = { lat: a.latitude ?? NaN, lon: a.longitude ?? NaN }; if (a.latitude !== undefined && a.longitude === undefined) fail('Give both latitude and longitude.'); }
      if (['rendezvous', 'match', 'dock'].includes(a.mode)) {
        const o = v.target?.kind === 'vessel' ? u.vessels.find((x) => x.id === v.target!.id)! : fail('Target a vessel first with set_target.');
        if (o.body !== v.body || o.ground) fail(`${o.name} is not in flight in the same sphere of influence.`);
        if (a.mode === 'rendezvous') { ap.phase = 'plan'; if (a.within) ap.data.within = a.within; }
        if (a.mode === 'dock') {
          const goal = o.parts.find((q) => q.id === v.target!.port) ?? fail('The target has no free docking port.');
          const mine = v.parts.find((p) => def(p).port && !p.dock && def(p).port === def(goal).port); if (!mine) return fail('This vessel has no free port of matching size.');
          if (len(relTarget(u, v)!.r) > 1000) fail('Rendezvous to within 1 km first.'); if (!v.parts.some((p) => def(p).rcs)) fail('Docking needs RCS thrusters.');
          ap.note = mine.id;
        }
      }
      if (v.prog && !v.prog.done) v.prog.done = true;
      v.ap = ap; s.sim.touch(v);
      return { autopilot: a.mode, next: 'advance; it stops when the autopilot finishes or fails' };
    },
  },
  science: {
    desc: 'action list: stored data and what can be measured here. run: use instruments (one part, or all). transmit: send stored data (needs link and charge).', roles: S, input: z.object({ vessel: vessel.optional(), action: z.enum(['list', 'run', 'transmit']), part: z.string().optional() }),
    run: (s, a) => {
      const v = a.action === 'list' ? pick(s, a.vessel) : command(s, a.vessel), u = s.sim.u;
      if (a.action === 'transmit') return { result: transmit(s.sim, v), total_science: u.science.total };
      if (a.action === 'list') return { situation: situation(u, v), biome: s.sim.where(v).biome, stored: v.parts.flatMap((p) => p.data.map((d) => ({ part: p.id, title: d.title, value_if_returned: d.value * (1 - (u.science.subjects[d.subject] ?? 0)) }))), instruments: v.parts.filter((p) => def(p).exp).map((p) => ({ part: p.id, experiment: def(p).exp, works_here: EXPERIMENTS[def(p).exp!].where.includes(situation(u, v)) && !(EXPERIMENTS[def(p).exp!].air && !bodyOf(u, v).atm), spent: p.used || undefined })), total_science: u.science.total };
      const l = v.parts.filter((p) => def(p).exp && (!a.part || p.id === a.part || p.id.startsWith(a.part + '#')));
      if (!l.length) fail(a.part ? `No instrument '${a.part}'.` : `${v.name} has no instruments.`);
      return { results: l.map((p) => sample(s.sim, v, def(p).exp!, p)) };
    },
  },
  crew: {
    desc: 'action roster: all crew. crew_report, eva_report, sample (landed), flag (landed): done by crew aboard. repair: name goes on EVA to fix to_part, on to_vessel if given (within 60 m and 1 m/s); engineers always succeed. transfer: move a named crew member to another part or to a nearby or docked vessel (within 200 m and 2 m/s).', roles: S,
    input: z.object({ vessel: vessel.optional(), action: z.enum(['roster', 'crew_report', 'eva_report', 'sample', 'flag', 'repair', 'transfer']), name: z.string().optional(), to_vessel: z.string().optional(), to_part: z.string().optional() }),
    run: (s, a) => {
      const u = s.sim.u;
      if (a.action === 'roster') return { crew: Object.values(u.crew) };
      const v = pick(s, a.vessel ?? (a.name ? u.vessels.find((x) => crewOf(x).includes(a.name))?.id : undefined)), who = crewOf(v);
      if (!who.length) fail(`Nobody is aboard ${v.name}.`);
      if (a.action === 'transfer') { if (!a.name) fail(`Name the crew member. Aboard: ${who.join(', ')}.`); const to = a.to_vessel ? pick(s, a.to_vessel) : v; if (to !== v && !fit(u, a.name)) fail(`${a.name} is too ill to leave the cabin.`); try { return { result: moveCrew(s.sim, v, a.name, to, a.to_part) }; } catch (e) { return fail((e as Error).message); } }
      if (a.action === 'repair') {
        const w = a.to_vessel ? pick(s, a.to_vessel) : v, no = evaAllowed(u, v) ?? evaAllowed(u, w);
        if (no) fail(no);
        if (w !== v && (w.body !== v.body || len(sub(w.r, v.r)) > 60 || len(sub(w.v, v.v)) > 1)) fail(`${w.name} is ${w.body === v.body ? len(sub(w.r, v.r)).toFixed(0) + ' m away at ' + len(sub(w.v, v.v)).toFixed(1) + ' m/s' : 'elsewhere'}; repair needs 60 m and 1 m/s.`);
        const bad = w.parts.filter(known);
        if (!a.to_part) fail(`Give to_part. Known faults on ${w.name}: ${bad.map((p) => `${p.id} (${p.fault})`).join(', ') || 'none'}.`);
        const worker = a.name ?? who.find((n) => u.crew[n].role === 'engineer') ?? who[0];
        if (!who.includes(worker)) fail(`${worker} is not aboard ${v.name}. Aboard: ${who.join(', ')}.`);
        if (!fit(u, worker)) fail(`${worker} is too ill to go outside.`);
        const l = w.parts.filter((p) => p.id === a.to_part || p.id.startsWith(a.to_part + '#'));
        if (!l.length) fail(`No part '${a.to_part}' on ${w.name}.`);
        return { result: l.map((p) => repairPart(s.sim, worker, w, p)) };
      }
      if (!who.some((n) => fit(u, n))) fail('Everyone aboard is too ill for this.');
      if (a.action !== 'crew_report') { const why = evaAllowed(u, v); if (why) fail(why); }
      if (a.action === 'flag') { if (!v.ground) fail('Land first.'); const k = 'flag:' + v.body; if (k in u.flags) return { result: 'A flag already stands here.' }; u.flags[k] = u.ut; s.sim.event(v, 'flag', `${who[0]} planted a flag on ${bodyOf(u, v).name}.`); return { result: 'Flag planted.' }; }
      return { result: sample(s.sim, v, a.action, v.parts.find((p) => p.crew.length)!) };
    },
  },
  transfer_resource: {
    desc: 'Move methalox, lh2, mono, xenon, ec, ore or supplies between two parts of one vessel (docked vessels count as one). Part names match all symmetric copies. Takes effect at once.', roles: [...F, 'engineer'],
    input: z.object({ vessel: vessel.optional(), resource: z.enum(['methalox', 'lh2', 'mono', 'xenon', 'ec', 'ore', 'supplies']), from: z.string(), to: z.string(), amount: num.positive().optional().describe('kg (or charge units); default all that fits') }),
    run: (s, a) => {
      const v = command(s, a.vessel), r = a.resource as Resource, get = (id: string): VPart[] => { const l = v.parts.filter((p) => p.id === id || p.id.startsWith(id + '#')); return l.length ? l : fail(`No part '${id}' on ${v.name}. Parts holding ${r}: ${v.parts.filter((p) => p.cap[r]).map((p) => p.id).join(', ') || 'none'}.`); };
      const from = get(a.from), to = get(a.to), have = from.reduce((n, p) => n + (p.res[r] ?? 0), 0), room = to.filter((p) => !from.includes(p)).reduce((n, p) => n + (p.cap[r] ?? 0) - (p.res[r] ?? 0), 0);
      if (!to.some((p) => p.cap[r])) fail(`'${a.to}' cannot hold ${r}.`);
      const move = Math.min(have, room, a.amount ?? Infinity);
      if (move <= 0) fail(have <= 0 ? `'${a.from}' holds no ${r}.` : `'${a.to}' is full.`);
      for (const p of from) if (p.res[r]) p.res[r] = p.res[r]! * (1 - move / have);
      for (const p of to) if (p.cap[r] && !from.includes(p)) p.res[r] = (p.res[r] ?? 0) + ((p.cap[r]! - (p.res[r] ?? 0)) * move) / room;
      s.sim.touch(v); s.sim.event(v, 'transfer', `${v.name}: moved ${move.toFixed(0)} of ${r} from ${a.from} to ${a.to}.`);
      return { moved: move, from_left: have - move, to_now: to.reduce((n, p) => n + (p.res[r] ?? 0), 0) };
    },
  },
  get_environment: {
    desc: 'Weather and space weather: wind by altitude now and in the coming hours, dust on Rusk, solar flares in progress and expected within a day, and for a vessel its radiation and supplies.', reads: true, input: z.object({ vessel: vessel.optional(), body: z.string().optional() }),
    run: (s, a) => {
      const u = s.sim.u, v = a.vessel ? pick(s, a.vessel) : undefined, b = a.body ? bodyBy(s, a.body) ?? fail(`No body '${a.body}'.`) : v ? bodyOf(u, v) : u.sys.bodies[u.sys.home], f = activeFlare(u), top = b.atm?.height ?? 0;
      const at = (t: number): Record<string, unknown> => ({ in_hours: (t - u.ut) / 3600, wind: [0, 0.03, 0.07, 0.12, 0.16, 0.2, 0.28, 0.4].map((h) => { const w = wind(u.sys.seed, b, h * top, t); return `${(h * top / 1000).toFixed(0)} km: ${Math.hypot(w.east, w.north).toFixed(0)} m/s from ${((Math.atan2(-w.east, -w.north) / DEG + 360) % 360).toFixed(0)}`; }) });
      return {
        realism: s.realism, ut: u.ut, body: b.id,
        winds: !u.realism.winds ? 'calm (not simulated here)' : !b.atm ? 'no atmosphere' : [0, 1, 2, 4, 8].map((h) => at(u.ut + h * 3600)), ...(b.id === 'rusk' && u.realism.winds ? { sunlight_through_dust: dustFactor(u, 'rusk') } : {}),
        solar_flare: !u.realism.storms ? 'not simulated here' : f ? { strength: f.level, ends_ut: f.end } : 'quiet', flares_expected: warnedFlares(u).map((x) => ({ strength: x.level, starts_ut: x.start, ends_ut: x.end, dose_if_unprotected: (x.level * 4 * (x.end - x.start)) / DAY })),
        ...(v ? { vessel: { id: v.id, in_shadow: inShadow(u, v), load_limit_kPa_deg: Number.isFinite(loadLimit(v)) ? loadLimit(v) / 1000 : 'not slender', ...careOf(s, v) } } : {}),
      };
    },
  },
  simulate: {
    desc: 'Rehearse up to 12 tool calls on a copy of the mission without affecting it. The copy has no failures or flares, so real flights can differ. 12 rehearsals per mission. Example: {"steps":[{"tool":"stage"},{"tool":"advance","args":{"seconds":120}}]}', reads: true, roles: ['director', 'pilot', 'navigator', 'engineer'],
    input: z.object({ steps: z.array(z.object({ tool: z.string(), args: z.record(z.string(), z.any()).optional() }).strict()).min(1).max(12) }),
    run: (s, a, c) => {
      if (s.sim.u.mission.id !== 'sandbox' && s.rehearsals >= 12) fail('All 12 rehearsals for this mission are used.');
      for (const x of a.steps) if (!Object.hasOwn(TOOLS, x.tool) || ['simulate', 'start_mission', 'finish_mission', 'save_checkpoint', 'load_checkpoint', 'post_message', 'go_no_go'].includes(x.tool)) fail(`'${x.tool}' cannot be rehearsed.`);
      if (a.steps.some((x: { tool: string; args?: { seconds?: unknown } }) => x.tool === 'advance' && x.args?.seconds !== undefined && !(Number(x.args.seconds) > 0))) fail('advance needs positive seconds.');
      const span = a.steps.reduce((n: number, x: { tool: string; args?: { seconds?: number } }) => n + (x.tool === 'advance' ? (x.args?.seconds ?? 86400) : 0), 0); if (span > 3e7) fail('Rehearsals are limited to 3e7 simulated seconds.');
      s.rehearsals++;
      const copy = s.rehearsalCopy(), out: unknown[] = [];
      for (const x of a.steps) { const r = copy.call(x.tool, x.args ?? {}, { ...c, seen: Infinity }); out.push({ tool: x.tool, ok: r.ok, result: r.data ? thin(structuredClone(r.data)) : r.text.slice(0, 2600) }); if (!r.ok) break; }
      return { rehearsal: true, note: 'Random part failures and solar flares are not rehearsed; the real flight may differ.', left: s.sim.u.mission.id === 'sandbox' ? 'unlimited' : 12 - s.rehearsals, steps: out };
    },
  },
  view_image: {
    desc: 'Return a picture (PNG) for models that can see: view map (orbits around a body or vessel) or vessel (side view of the part stack), with a short text summary.', reads: true,
    input: z.object({ view: z.enum(['map', 'vessel']), focus: z.string().optional().describe('Body or vessel for the map'), span_km: num.positive().optional().describe('Half-width of the map'), vessel: vessel.optional() }),
    run: (s, a) => {
      const st = stateView(s);
      if (a.view === 'vessel') { const v = pick(s, a.vessel ?? a.focus); return { png: renderVessel(st.vessels.find((x) => x.id === v.id)!), picture: `side view of ${v.name}`, height: topo(v).topZ - topo(v).bottomZ, parts_top_to_bottom: [...v.parts].filter((p) => !def(p).radial).sort((x, y) => y.pos[2] - x.pos[2]).map((p) => p.id) }; }
      const v = a.focus && !bodyBy(s, a.focus) ? pick(s, a.focus) : a.focus ? null : a.vessel ? pick(s, a.vessel) : s.sim.u.vessels.find((x) => x.kind === 'craft'), focus = v ? v.id : a.focus ? bodyBy(s, a.focus)!.id : s.sim.u.sys.home;
      return { png: renderMap(st, systemView(s), { focus, span: a.span_km ? a.span_km * 1000 : undefined }), picture: `map centred on ${v ? v.name : focus}, seen from the north`, vessels: s.sim.u.vessels.filter((x) => x.kind !== 'debris').map((x) => { const o = orbitOf(s.sim.u, x), R = bodyOf(s.sim.u, x).radius; return x.ground ? `${x.name}: on ${x.body}` : `${x.name}: ${km(o.pe - R)} x ${Number.isFinite(o.ap) ? km(o.ap - R) : 'escape'} km about ${x.body}`; }) };
    },
  },
  contracts: {
    desc: 'Campaign only. action list: offers and active contracts with progress; accept or abandon with id (abandoning costs the penalty).', roles: ['director', 'engineer', 'navigator', 'pilot', 'scientist'], input: z.object({ action: z.enum(['list', 'accept', 'abandon']), id: num.int().optional() }),
    run: (s, a, cl) => {
      const u = s.sim.u, c = u.campaign ?? fail('Contracts exist only in the campaign mission.');
      if (a.action !== 'list') { if (cl.role !== 'director') fail('Only the director signs contracts.'); if (a.id === undefined) fail('Give id.'); const r = a.action === 'accept' ? accept(s.sim, a.id) : abandon(s.sim, a.id); return typeof r === 'string' ? (a.action === 'accept' ? fail(r) : { result: r }) : { accepted: r.id, title: r.title, due_ut: r.deadline, reward: r.reward }; }
      const day = (t: number): number => (t - u.ut) / DAY;
      return { ut: u.ut, funds: funds(u), reputation: c.rep, upkeep_per_day: UPKEEP, offers: c.contracts.filter((x) => x.state === 'offered').map((x) => ({ id: x.id, title: x.title, brief: x.brief, reward: x.reward, penalty: x.penalty, reputation: x.rep, days_to_complete: x.days, offer_ends_in_days: day(x.expires) })), active: c.contracts.filter((x) => x.state === 'active').map((x) => ({ id: x.id, title: x.title, brief: x.brief, reward: x.reward, days_left: day(x.deadline!), progress: progress(s.sim, x).note })), finished: c.contracts.filter((x) => x.state === 'done' || x.state === 'failed').map((x) => `${x.id} ${x.title}: ${x.state}`), new_offers_in_days: day(c.nextOffer) };
    },
  },
  research: {
    desc: 'Campaign only. action list: technologies, their cost in science, prerequisites and parts; unlock with id spends science.', roles: ['director', 'engineer', 'scientist'], input: z.object({ action: z.enum(['list', 'unlock']), id: z.string().optional() }),
    run: (s, a) => {
      const u = s.sim.u, c = u.campaign ?? fail('Research exists only in the campaign mission.');
      if (a.action === 'unlock') { const e = research(s.sim, a.id ?? fail('Give id.')); if (e) fail(e); }
      return { science_available: u.science.total - c.sciSpent, technologies: Object.entries(TECH).map(([id, t]) => ({ id, about: t.about, cost: t.cost, needs: t.needs, known: c.tech.includes(id), parts: t.parts.join(', ') })) };
    },
  },
  go_no_go: {
    desc: 'Team poll. action call: open a poll with question. vote: answer go or no-go with an optional reason. status: read the result. Polls inform; they do not block commands.', input: z.object({ action: z.enum(['call', 'vote', 'status']), question: z.string().max(400).optional(), vote: z.enum(['go', 'no-go']).optional(), reason: z.string().max(400).optional() }),
    run: (s, a, c) => {
      if (a.action === 'call') { s.poll = { question: a.question ?? fail('Give question.'), by: c.name, open: true, votes: { [c.name]: { vote: 'go' } } }; s.messages.push({ n: s.messages.length + 1, ut: s.sim.u.ut, from: c.name, role: c.role, text: `GO/NO-GO POLL: ${a.question} Answer with go_no_go {"action":"vote"}.` }); }
      const p = s.poll ?? fail('No poll has been called.');
      if (a.action === 'vote') { p.votes[c.name] = { vote: a.vote ?? fail('Give vote.'), reason: a.reason }; if (a.vote === 'no-go') s.messages.push({ n: s.messages.length + 1, ut: s.sim.u.ut, from: c.name, role: c.role, text: `NO-GO: ${a.reason ?? 'no reason given'}` }); }
      const team = [...s.clients.values()].filter((x) => x.online && x.role !== 'observer').map((x) => x.name), waiting = team.filter((n) => !(n in p.votes)), no = Object.entries(p.votes).filter((e) => e[1].vote === 'no-go');
      return { question: p.question, called_by: p.by, result: no.length ? 'NO-GO' : waiting.length ? 'waiting' : 'GO', go: Object.entries(p.votes).filter((e) => e[1].vote === 'go').map((e) => e[0]), no_go: no.map(([n, v]) => ({ name: n, reason: v.reason })), waiting_for: waiting };
    },
  },
  drive: {
    desc: 'Drive a landed vessel with at least three rover wheels to a latitude and longitude. Progress happens during advance.', roles: F, input: z.object({ vessel: vessel.optional(), latitude: num.min(-90).max(90).optional(), longitude: num.min(-180).max(180).optional(), speed: num.positive().optional() }),
    run: (s, a) => { const v = command(s, a.vessel), w = v.parts.filter((p) => def(p).wheel); if (a.latitude === undefined || a.longitude === undefined) { v.drive = null; return { driving: false }; } if (w.length < 3) fail('Driving needs at least three rover wheels.'); if (!v.ground || v.ground.splash || v.ground.tipped) fail('The rover must be upright on land.'); const speed = Math.min(a.speed ?? 12, 12); v.drive = { lat: a.latitude, lon: a.longitude, speed }; const d = angleBetween(v.ground!.dir, latLonDir(a.latitude, a.longitude)) * bodyOf(s.sim.u, v).radius; return { distance: d, eta: d / speed, energy_needed: (d / speed) * 1.5, charge: total(v, 'ec') }; },
  },
  recover_vessel: { desc: 'Recover a vessel landed or splashed down on Tellus: returns crew, stored science at full value and part of its cost.', roles: ['director', 'pilot', 'engineer'], input: z.object({ vessel: vessel.optional() }), run: (s, a) => { try { return { result: recover(s.sim, pick(s, a.vessel)) }; } catch (e) { return fail((e as Error).message); } } },
  evaluate: { desc: "Evaluate an expression, optionally on a vessel's telemetry, e.g. 'sqrt(3.5316e12/700000)' or 'stop_agl'.", reads: true, input: z.object({ expression: z.string(), vessel: vessel.optional() }), run: (s, a) => { const c = compile(a.expression), v = c.names.length ? pick(s, a.vessel) : undefined; for (const n of c.names) if (!(n in VARS) && !(v?.prog && n in v.prog.vars)) fail(`Unknown variable '${n}'. Variables: ${Object.keys(VARS).join(', ')}.`); return { value: v ? evalOn(s.sim.u, v, a.expression) : c.run(() => 0) }; } },
  get_events: { desc: 'Flight event log, newest last.', reads: true, input: z.object({ since_ut: num.optional(), vessel: z.string().optional(), limit: num.int().min(1).max(200).optional() }), run: (s, a) => ({ events: s.sim.u.events.filter((e) => e.ut >= (a.since_ut ?? 0) && (!a.vessel || e.vessel === (s.sim.find(a.vessel)?.id ?? a.vessel))).slice(-(a.limit ?? 40)).map((e) => `[${e.ut.toFixed(1)}] ${e.vessel ?? '-'} ${e.type}: ${e.msg}`) }) },
  post_message: { desc: 'Post to the shared mission log that all team members and the viewer can read. Use it for plans, hand-offs and go/no-go calls.', input: z.object({ text: z.string().min(1).max(4000), to: z.string().optional() }), run: (s, a, c) => { if (c.seen === s.messages.length) c.seen++; s.messages.push({ n: s.messages.length + 1, ut: s.sim.u.ut, from: c.name, role: c.role, to: a.to, text: a.text }); return { posted: s.messages.length }; } },
  read_messages: { desc: 'Read the shared mission log, from message number since (exclusive).', reads: true, input: z.object({ since: num.int().min(0).optional() }), run: (s, a, c) => { const all = s.messages.filter((m) => m.n > (a.since ?? 0)), out = a.since === undefined ? all.slice(-60) : all.slice(0, 60); c.seen = Math.max(c.seen, out.at(-1)?.n ?? 0); return { messages: out, ...(all.length > out.length ? { not_shown: all.length - out.length } : {}), team: [...s.clients.values()].map((c) => ({ name: c.name, role: c.role, calls: c.calls })) }; } },
  save_checkpoint: { desc: 'Sandbox only: save the whole simulation under a name.', roles: ['director', 'pilot'], input: z.object({ name: z.string().max(40).optional() }), run: (s, a) => { if (s.sim.u.mission.id !== 'sandbox') fail('Checkpoints are available only in the sandbox; missions are flown once.'); s.checkpoints.set(a.name ?? 'quick', JSON.stringify(s.sim.u)); return { saved: a.name ?? 'quick', ut: s.sim.u.ut }; } },
  load_checkpoint: { desc: 'Sandbox only: restore a saved simulation.', roles: ['director', 'pilot'], input: z.object({ name: z.string().max(40).optional() }), run: (s, a) => { if (s.sim.u.mission.id !== 'sandbox') fail('Checkpoints are available only in the sandbox.'); const c = s.checkpoints.get(a.name ?? 'quick') ?? fail(`No checkpoint '${a.name ?? 'quick'}'. Saved: ${[...s.checkpoints.keys()].join(', ') || 'none'}.`); s.restore(c); return { restored: a.name ?? 'quick', ut: s.sim.u.ut }; } },
  finish_mission: { desc: 'End the mission and return the final score report. No further flight is possible in this mission afterwards.', roles: ['director'], input: z.object({ summary: z.string().max(2000).optional() }), run: (s) => { s.sim.u.mission.finished = true; return s.report(); } },
};
