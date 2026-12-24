import { sunlight } from './operations.ts';
import { type V3, dot, len, qrot, sub } from './vec.ts';
import { air } from './bodies.ts';
import { activeFlare, DAY, sunDir, warnedFlares } from './environment.ts';
import { hash01 } from './rng.ts';
import type { Sim } from './sim.ts';
import type { Universe, Vessel, VPart } from './types.ts';
import { crewOf, def, draw, massProps, topo, total } from './vessel.ts';
import { destroy } from './structure.ts';
import { AFFECTED } from './instruments.ts';
import { type Cause, causesFor, has, inflict, isCause, jetLoss, kindOf, leakRate, nextTurn, NOTICE } from './faults.ts';

// ---- Part failures -----------------------------------------------------------------

export type Fault = 'shutdown' | 'low thrust' | 'leak' | 'dead' | 'jammed' | 'no ignitions left';
/** Chance of failure per flight and the fault it causes, for standard-grade parts. */
function risk(p: VPart): { p: number; fault: Fault; burn?: boolean } | null {
  const d = def(p);
  if (d.engine) return d.engine.fuel === 'solid' ? null : { p: 0.07, fault: 'shutdown', burn: true };
  if (d.cat === 'tank' && d.res?.methalox) return { p: 0.03, fault: 'leak' };
  if (d.antenna) return { p: 0.09, fault: 'dead' };
  if (d.solar) return { p: 0.06, fault: 'jammed' };
  if (d.torque) return { p: d.cat === 'control' ? 0.07 : 0.03, fault: 'dead' };
  if (d.exp) return { p: 0.07, fault: 'dead' };
  if (d.chute) return { p: 0.02, fault: 'jammed' };
  if (d.recycle) return { p: 0.05, fault: 'dead' };
  return null;
}
export const GRADES = { standard: { cost: 1, risk: 1 }, high: { cost: 1.4, risk: 0.35 } } as const;
export type Grade = keyof typeof GRADES;

/** Decides at launch what will fail and when; outcomes depend only on seed, launch number and part id. */
export function assignFates(u: Universe, v: Vessel, grade: Grade): void {
  const count = new Map<string, number>();
  for (const p of v.parts) {
    const n = count.get(p.def) ?? 0;
    count.set(p.def, n + 1);
    p.key = `${u.mission.id}/${u.launches}/${v.id}/${p.def}/${n}`;
    const h = (k: string): number => hash01(u.sys.seed, `${p.key}/${k}`);
    if (u.realism.engines && def(p).engine) p.gain = 1 + (h('gain') - 0.5) * 0.03;
    if (!u.realism.failures) continue;
    const r = risk(p);
    if (u.realism.hidden) {
      const causes = causesFor(def(p));
      if (!causes.length || h('fail') >= (r?.p ?? 0.04) * GRADES[grade].risk) continue;
      const fault = causes[Math.floor(h('kind') * causes.length)];
      p.fate =
        kindOf(fault).symptom === 'thrust'
          ? { fault, burn: 3 + 160 * h('when') ** 1.5 }
          : { fault, ut: u.ut + 200 + 30 * DAY * h('when') ** 3 };
      continue;
    }
    if (!r || h('fail') >= r.p * GRADES[grade].risk) continue;
    if (r.burn) p.fate = { fault: h('kind') < 0.5 ? 'shutdown' : 'low thrust', burn: 3 + 160 * h('when') ** 1.5 };
    else p.fate = { fault: r.fault, ut: u.ut + 200 + 30 * DAY * h('when') ** 3 };
  }
}
/** Probability that no part of the design fails, and the worst contributors. */
export function reliability(parts: VPart[], grade: Grade): { noFailure: number; expectedFailures: number } {
  let ok = 1,
    n = 0;
  for (const p of parts) {
    const r = risk(p);
    if (r) {
      ok *= 1 - r.p * GRADES[grade].risk;
      n += r.p * GRADES[grade].risk;
    }
  }
  return { noFailure: ok, expectedFailures: n };
}

const SYMPTOM: Record<Fault, string> = {
  shutdown: 'shut down: chamber pressure lost',
  'low thrust': 'is running at 60% thrust',
  leak: 'is losing propellant',
  dead: 'stopped responding',
  jammed: 'is jammed',
  'no ignitions left': 'did not light: no ignitions left',
};
export function strike(sim: Sim, v: Vessel, p: VPart, fault: Fault | Cause): void {
  if (isCause(fault)) {
    inflict(sim.u, v, p, fault);
    return;
  }
  p.fate = undefined;
  p.fault = fault;
  v.rev++;
  sim.touch(v);
  // A leak shows only in the propellant figures until it is large.
  if (fault !== 'leak') sim.event(v, 'anomaly', `${v.name}: ${p.id} (${def(p).name}) ${SYMPTOM[fault]}.`, true);
}
/** Reports that readings deviate, without saying why. */
function notice(sim: Sim, v: Vessel, p: VPart): void {
  p.ail!.told = true;
  sim.event(v, 'anomaly', `${v.name}: readings differ from what was expected: ${AFFECTED[kindOf(p.ail!.cause).symptom](p)}.`, true);
}
/** Development of hidden faults over a slow update. */
function ailTick(sim: Sim, v: Vessel, p: VPart, dt: number): void {
  const a = p.ail!;
  a.grown = Math.min(1, a.grown + dt / 3600);
  if (a.cause === 'tank_leak') p.res.methalox = Math.max(0, p.res.methalox! - p.cap.methalox! * leakRate(a) * dt);
  if (a.cause === 'stuck_jet') draw(v, 'mono', jetLoss(a) * dt);
  if (!a.told && kindOf(a.cause).symptom !== 'thrust' && sim.u.ut >= a.since + NOTICE - 1e-6) notice(sim, v, p);
}
export function faultTick(sim: Sim, v: Vessel, dt: number): void {
  for (const p of v.parts) {
    if (p.ail) ailTick(sim, v, p, dt);
    if (p.fault === 'leak' && p.res.methalox) {
      p.res.methalox = Math.max(0, p.res.methalox - p.cap.methalox! * 4e-5 * dt);
      if (p.res.methalox < p.cap.methalox! * 0.75 && !p.told) {
        p.told = true;
        sim.event(v, 'anomaly', `${v.name}: ${p.id} ${SYMPTOM.leak}; ${p.res.methalox.toFixed(0)} kg left in it.`, true);
      }
    }
    // After the drain, so a new leak is not charged for time before it opened.
    if (p.fate?.ut !== undefined && sim.u.ut >= p.fate.ut) strike(sim, v, p, p.fate.fault);
  }
}
export function burnFate(sim: Sim, v: Vessel): void {
  for (const e of topo(v).engines) {
    if (e.fate?.burn !== undefined && (e.burn ?? 0) >= e.fate.burn) strike(sim, v, e, e.fate.fault);
    // An engine shows its trouble after two seconds of running.
    if (e.ail && !e.ail.told && kindOf(e.ail.cause).symptom === 'thrust' && (e.burn ?? 0) >= e.ail.mark! + 2) notice(sim, v, e);
  }
}
/** Time of the next scheduled failure or change in a hidden fault, so coasts stop exactly there. */
export const fateTime = (v: Vessel, ut: number): number => v.parts.reduce((t, p) => Math.min(t, p.fate?.ut ?? Infinity), nextTurn(v, ut));
/** What may be called by name: announced failures and confirmed causes. */
export const label = (p: VPart): Fault | Cause | undefined =>
  (p.fault !== 'leak' || p.told ? p.fault : undefined) ?? (p.ail?.found ? p.ail.cause : undefined);

const REMOTE = new Set<Fault>(['dead', 'jammed']);
/** One remote power cycle per fault; works about a third of the time. */
export function resetPart(sim: Sim, v: Vessel, p: VPart): string {
  if (!p.fault || (p.fault === 'leak' && !p.told)) return `${p.id} reports no fault.`;
  if (!REMOTE.has(p.fault as Fault)) return `${p.id}: a power cycle cannot fix '${p.fault}'.`;
  if (p.tries) return `${p.id}: already power cycled without effect.`;
  p.tries = 1;
  if (hash01(sim.u.sys.seed, `reset/${p.key}`) > 0.35)
    return `${p.id}: power cycle had no effect. Only a crew member on EVA can repair it.`;
  p.fault = undefined;
  p.tries = undefined;
  v.rev++;
  sim.touch(v);
  sim.event(v, 'repaired', `${v.name}: ${p.id} is working again after a power cycle.`);
  return `${p.id}: back in operation.`;
}
function unskilled(sim: Sim, name: string, p: VPart): string | null {
  const { role } = sim.u.crew[name],
    key = `${name}>${p.key}`;
  if (role === 'engineer') return null;
  if (sim.u.flags['tried:' + key]) return `${name} has already tried and failed; an engineer is needed.`;
  sim.u.flags['tried:' + key] = sim.u.ut;
  return hash01(sim.u.sys.seed, key) > 0.4 ? `${name} (${role}) could not repair ${p.id}. An engineer always succeeds.` : null;
}
/** Removes the fault if it is the suspected one. The refusal is the same for a healthy part and for another fault. */
function cure(sim: Sim, v: Vessel, p: VPart, suspect: string, how: string): string {
  if (p.fault !== suspect && !(p.ail && has(p, suspect as Cause)))
    return `${how} on ${p.id} for ${suspect} changed nothing. The symptoms persist.`;
  if (p.fault === suspect) {
    p.fault = undefined;
    p.told = undefined;
    p.starts = 0;
  } else p.ail = undefined;
  p.tries = undefined;
  v.rev++;
  sim.touch(v);
  sim.event(v, 'repaired', `${v.name}: ${how.toLowerCase()} on ${p.id} succeeded; its readings are normal again.`);
  return `${p.id}: ${suspect} is cured.`;
}
/** Expert realism: one power cycle per part, for a stated suspicion. */
export function resetFor(sim: Sim, v: Vessel, p: VPart, suspect: string): string {
  if (p.tries) return `${p.id}: already power cycled without effect.`;
  p.tries = 1;
  // Named electrical failures keep their chance.
  if (!isCause(suspect) && hash01(sim.u.sys.seed, `reset/${p.key}`) > 0.35)
    return `${p.id}: power cycle had no effect. Only a crew member on EVA can repair it.`;
  return cure(sim, v, p, suspect, 'Power cycle');
}
/** Expert realism: outside work for a stated suspicion. */
export const repairFor = (sim: Sim, name: string, v: Vessel, p: VPart, suspect: string): string =>
  unskilled(sim, name, p) ?? cure(sim, v, p, suspect, 'Repair');
export function repairPart(sim: Sim, name: string, v: Vessel, p: VPart): string {
  if (!p.fault || (p.fault === 'leak' && !p.told)) return `${p.id} has no known fault.`;
  const no = unskilled(sim, name, p);
  if (no) return no;
  p.fault = undefined;
  p.tries = undefined;
  p.told = undefined;
  p.starts = 0;
  v.rev++;
  sim.touch(v);
  sim.event(v, 'repaired', `${name} repaired ${p.id} on ${v.name}.`);
  return `${name} repaired ${p.id}.`;
}

// ---- Loads -----------------------------------------------------------------------------

/** Largest dynamic pressure times angle of attack a slender vehicle withstands, Pa deg. Short capsules are exempt. */
export function loadLimit(v: Vessel): number {
  const t = topo(v),
    wide = Math.max(...v.parts.filter((p) => !def(p).radial).map((p) => def(p).d)),
    ratio = (t.topZ - t.bottomZ) / wide;
  return ratio < 3.2 ? Infinity : 3.8e6 / ratio;
}
export function loads(sim: Sim, v: Vessel, q: number, angle: number, g: number, dt: number): void {
  const load = q * angle;
  if (load > 5e4) {
    const max = loadLimit(v);
    if (load > max) {
      const com = massProps(v).com[2],
        stack = v.parts.filter((p) => p.parent && p.at !== 'side'),
        joints = stack.filter((p) => def(p).decouple),
        l = joints.length ? joints : stack;
      const p = l.sort((a, b) => Math.abs(a.pos[2] - com) - Math.abs(b.pos[2] - com))[0];
      if (p) {
        destroy(
          sim,
          v,
          [p.id],
          `structural failure: ${(q / 1000).toFixed(0)} kPa at ${angle.toFixed(0)} deg angle of attack gives ${(load / 1000).toFixed(0)} kPa deg, limit ${(max / 1000).toFixed(0)}`,
        );
        return;
      }
    }
  }
  if (g > 9 && crewOf(v).length) {
    v.strain = (v.strain ?? 0) + (g - 9) ** 2 * dt;
    if (v.strain > 600 && !(sim.u.ut < (v.blackout ?? 0))) {
      v.blackout = sim.u.ut + 90;
      sim.event(v, 'crew_blackout', `${v.name}: crew unconscious after ${g.toFixed(0)} g; no manual commands for 90 s.`, true);
    }
    if (v.strain > 4000) for (const c of crewOf(v)) loseCrew(sim, v, c, `sustained ${g.toFixed(0)} g`);
  } else if (v.strain) v.strain = Math.max(0, v.strain - 5 * dt);
}

// ---- Crew needs ----------------------------------------------------------------------------

/** Supplies eaten per person per Tellus day, kg. */
export const RATION = 2.5;
export const recycling = (v: Vessel): number =>
  total(v, 'ec') > 1 ? Math.max(0, ...v.parts.map((p) => (p.fault || has(p, 'dead_unit') ? 0 : (def(p).recycle ?? 0)))) : 0;
/** Kilograms of supplies used per second. */
export const appetite = (v: Vessel): number => (crewOf(v).length * RATION * (1 - recycling(v))) / DAY;

export function loseCrew(sim: Sim, v: Vessel, name: string, why: string): void {
  for (const p of v.parts) p.crew = p.crew.filter((c) => c !== name);
  sim.u.crew[name] = { ...sim.u.crew[name], status: 'lost' };
  sim.event(v, 'crew_lost', `${name} died: ${why}.`, true);
}

/** Dose units per day at the vessel now: 4 makes a person ill, 8 is lethal. */
export function doseRate(u: Universe, v: Vessel, dt = 0): number {
  const b = u.sys.bodies[v.body],
    alt = len(v.r) - b.radius;
  if (b.atm && alt < b.atm.height) return 0;
  let rate = v.body === 'goliath' && len(v.r) < 4e7 ? 4 : 0;
  const f = activeFlare(u, u.ut - dt / 2),
    sun = f ? sunlight(u, v, dt) : 0;
  // Tellus deflects most of a flare close in.
  const guard = v.body === u.sys.home && alt < 2.5e6 ? 0.08 : 1;
  rate += (0.01 + (f ? f.level * 4 * sun : 0)) * guard;
  if (v.parts.some((p) => def(p).shelter)) rate *= 0.25;
  // Tail towards the star puts tanks and engines between it and the crew.
  if (f && dot(qrot(v.q, [0, 0, 1]), sunDir(u, v)) < -0.9 && total(v, 'methalox') + total(v, 'supplies') > 500) rate *= 0.5;
  return rate;
}

export function crewTick(sim: Sim, v: Vessel, dt: number): void {
  const u = sim.u,
    who = crewOf(v);
  if (!who.length) return;
  if (u.realism.lifeSupport) {
    const home = v.body === u.sys.home && !!v.ground,
      need = home ? 0 : appetite(v) * dt,
      got = draw(v, 'supplies', need),
      short = need > 0 ? 1 - got / need : 0,
      left = total(v, 'supplies') / (appetite(v) || 1);
    if (left < DAY && !home && !(`low:${v.id}` in u.flags)) {
      u.flags[`low:${v.id}`] = u.ut;
      sim.event(v, 'supplies_low', `${v.name}: supplies for ${(left / DAY).toFixed(1)} days left.`, true);
    }
    if (left > 2 * DAY) delete u.flags[`low:${v.id}`];
    for (const n of who) {
      const c = u.crew[n],
        was = c.hungry ?? 0;
      c.hungry = short > 1e-6 && !home ? was + dt * short : Math.max(0, was - dt * 2);
      if (!was && c.hungry) sim.event(v, 'supplies_out', `${v.name}: supplies are exhausted. ${n} can last about 2 days without.`, true);
      if (c.hungry > 2 * DAY) loseCrew(sim, v, n, 'no supplies for 2 days');
    }
  }
  if (u.realism.storms) {
    const add = (doseRate(u, v, dt) * dt) / DAY;
    for (const n of crewOf(v)) {
      const c = u.crew[n],
        was = c.dose ?? 0;
      c.dose = was + add;
      if (was < 4 && c.dose >= 4)
        sim.event(v, 'radiation', `${n} is ill from radiation (dose ${c.dose.toFixed(1)}; 8 is fatal). No EVA or science from ${n}.`, true);
      if (c.dose >= 8) loseCrew(sim, v, n, 'radiation');
    }
  }
}
export const fit = (u: Universe, name: string): boolean => (u.crew[name]?.dose ?? 0) < 4;

/** Announces flares a day ahead and when they begin and end. */
export function spaceWeather(sim: Sim): void {
  const u = sim.u;
  if (!u.realism.storms) return;
  const out = u.vessels.some((v) => v.kind === 'craft' && v.launched !== null);
  for (const f of warnedFlares(u)) {
    const k = `flare:${Math.round(f.start)}`;
    if (!(k in u.flags)) {
      u.flags[k] = u.ut;
      sim.event(
        null,
        'flare_warning',
        `Solar flare of strength ${f.level}/4 expected from UT ${f.start.toFixed(0)} to ${f.end.toFixed(0)}. Unshielded crew far from Tellus would take about ${((f.level * 4 * (f.end - f.start)) / DAY).toFixed(1)} dose units (4 = ill, 8 = fatal).`,
        out,
      );
    }
  }
  const now = activeFlare(u),
    k = now ? `flare-on:${Math.round(now.start)}` : '';
  if (now && !(k in u.flags)) {
    u.flags[k] = u.ut;
    sim.event(
      null,
      'flare',
      `Solar flare in progress, strength ${now.level}/4, until UT ${now.end.toFixed(0)}. Radio range is halved.`,
      out,
    );
  }
}

/** Entry plasma cuts radio links. */
export function plasma(u: Universe, v: Vessel): boolean {
  if (!u.realism.comms || v.ground || len(v.v) < 1900) return false;
  const b = u.sys.bodies[v.body],
    a = air(b, len(v.r) - b.radius);
  return a.rho > 0 && Math.sqrt(a.rho) * len(v.v) ** 3 > 2.5e8;
}
/** One-way signal time to the ground network, s. */
export function signalDelay(u: Universe, v: Vessel, distance: number): number {
  return u.realism.comms && !crewOf(v).length ? distance / 299792458 : 0;
}
export type { V3 };
export { sub };

/** Whether anything aboard can act on commands: crew, or a working probe core. */
export const canObey = (v: Vessel): boolean => crewOf(v).length > 0 || v.parts.some((p) => def(p).probe && p.fault !== 'dead');
