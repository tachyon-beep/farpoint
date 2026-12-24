import { createHash } from 'node:crypto';
import { type V3, add, angleBetween, cross, dot, len, norm, qaxis, qbetween, qconj, qmul, qnorm, qrot, scale, sub } from './vec.ts';
import {
  air,
  type Body,
  biome,
  bodyState,
  latLon,
  latLonDir,
  LAUNCH_SITE,
  makeSystem,
  rotAngle,
  spin,
  surfaceHeight,
  surfaceNormal,
  toInertial,
} from './bodies.ts';
import { type Conic, kepler, orbitInfo } from './orbit.ts';
import type { Craft, SimEvent, Universe, Uplink, Vessel } from './types.ts';
import { visit, reach, crewOf, burns, consume, def, massProps, topo, total } from './vessel.ts';
import { agl, airspeed, altitude, bodyOf, noseOf, orbitOf, targetDir } from './telemetry.ts';
import { attitudeOf, readAll, sight } from './instruments.ts';
import { has } from './faults.ts';
import { cool, tick } from './physics.ts';
import { contact, destroy, newVessel, proximity, separate } from './structure.ts';
import { cadence, coastLimit, evalOn, guide, startNode } from './guidance.ts';
import { nextEvent, type RailEvent, transition } from './predict.ts';
import { comms, power, surfaceWork } from './operations.ts';
import { compile } from './expr.ts';
import { CLASSIC, DAY, blind, flareEdge, type Realism } from './environment.ts';
import { assignFates, burnFate, crewTick, fateTime, faultTick, type Grade, loads, spaceWeather, strike } from './hazards.ts';

export const CREW_NAMES = ['Ada', 'Bex', 'Cyrus', 'Dova', 'Emil', 'Farah', 'Gus', 'Hana', 'Ivo', 'Juno', 'Kato', 'Lena'];
export interface Frame {
  ut: number;
  v: { id: string; b: string; p: V3; q: number[]; th: number; g: 0 | 1 }[];
}
export interface AdvanceResult {
  reason: string;
  from: number;
  to: number;
  events: SimEvent[];
  samples: Record<string, number>[];
}
/** Telemetry records: least spacing, s, and number kept per vessel. */
const RECORD = 5,
  RECORDS = 240;

const EMPTY = { id: 'sandbox', assist: 'full' } as unknown as Universe['mission'];
export function newUniverse(seed: number, realism: Realism = CLASSIC, shifted = false): Universe {
  return {
    ut: 0,
    sys: makeSystem(seed, shifted),
    vessels: [],
    events: [],
    nextId: 1,
    nextDebris: 1,
    crew: Object.fromEntries(
      CREW_NAMES.map((n, i) => [n, { name: n, role: (['pilot', 'engineer', 'scientist'] as const)[i % 3], status: 'available' }]),
    ),
    science: { total: 0, subjects: {}, log: [] },
    spent: 0,
    recovered: 0,
    peak: 0,
    propellant: 0,
    launches: 0,
    clock: { slow: 0, since: 0 },
    flags: {},
    mission: EMPTY,
    realism: { ...realism },
    flares: [],
    uplink: [],
    recoveries: [],
  };
}

/** Quantities updated only at the end of a step; conditions on them need a full look ahead. */
const SLOW = new Set(
  'link charge supplies faults crew_dose flare methalox mono ablator temperature mass max_thrust twr flameout'.split(' '),
);
/** Narrows a change from false at lo to true at hi. */
function narrow(hit: (t: number) => boolean, lo: number, hi: number, within = 0.1): number {
  while (hi - lo > within) {
    const m = (lo + hi) / 2;
    if (hit(m)) hi = m;
    else lo = m;
  }
  return hi;
}
/** Replaces the state while keeping the identity of vessel objects, so references held elsewhere stay valid. */
function putBack(u: Universe, from: Omit<Universe, 'sys' | 'events'>): void {
  const known = new Map(u.vessels.map((v) => [v.id, v])),
    vessels = from.vessels.map((v) => {
      const old = known.get(v.id);
      if (!old) return v;
      for (const k of Object.keys(old)) if (!(k in v)) delete old[k as keyof Vessel];
      return Object.assign(old, v);
    });
  Object.assign(u, from, { vessels });
}
/** A call ending this close to the end of a step, s, completes it: events there are already due. */
const EDGE = 2e-6;
const digests = new WeakMap<object, string>();
const worldDigest = (sys: Universe['sys']): string => {
  let d = digests.get(sys);
  if (!d) digests.set(sys, (d = createHash('sha256').update(JSON.stringify(sys)).digest('hex')));
  return d;
};

export class Sim {
  u: Universe;
  frames: Frame[] = [];
  frameBase = 0;
  /** Called after every step so the mission can check objectives. */
  watch: ((sim: Sim) => void) | null = null;
  private rails = new Map<string, { c: Conic; ev: RailEvent }>();
  private halt = false;
  /** State before a coast step that the last call looked into without completing it. */
  private anchor: { u: Omit<Universe, 'sys' | 'events'>; rails: Map<string, { c: Conic; ev: RailEvent }>; pending: SimEvent[] } | null =
    null;
  /** Guidance has already acted at this instant. */
  private guided = false;
  /** Events that became real between two advances and still have to be reported. */
  private backlog: SimEvent[] = [];
  private lastFrame = -1;
  /** Recent telemetry by vessel, taken at natural steps only. */
  history = new Map<string, Record<string, number>[]>();

  constructor(u: Universe) {
    this.u = u;
  }

  // ---- State helpers ----
  event(v: Vessel | null, type: string, msg: string, critical = false): void {
    this.u.events.push({ ut: this.u.ut, vessel: v?.id, type, msg, ...(critical ? { critical } : {}) });
    if (critical) this.halt = true;
  }
  /** Everything needed to undo a call; the star system never changes and is shared. */
  save(): () => void {
    const u = this.u,
      kept = this.copy(),
      n = u.events.length,
      { anchor, guided } = this,
      rails = new Map(this.rails),
      backlog = [...this.backlog];
    return () => {
      putBack(u, kept);
      u.events.length = n;
      this.u = u;
      for (const l of this.history.values()) while (l.length && l.at(-1)!.ut > u.ut) l.pop();
      Object.assign(this, { anchor, guided, rails, backlog, halt: false });
    };
  }
  private copy(): Omit<Universe, 'sys' | 'events'> {
    const { sys, events, ...rest } = this.u;
    void sys;
    void events;
    return structuredClone(rest);
  }
  /** Makes the instant last looked at real, because a command is about to act on it. */
  commit(): void {
    this.guided = false;
    if (!this.anchor) return;
    const { events } = this.u,
      mark = events.length;
    events.push(...this.anchor.pending);
    this.anchor = null;
    this.watch?.(this);
    this.backlog.push(...events.slice(mark));
    this.halt = false;
  }
  /** Returns to the start of an unfinished coast step. */
  private resume(): void {
    if (!this.anchor) return;
    putBack(this.u, this.anchor.u);
    this.rails = this.anchor.rails;
    this.anchor = null;
    this.guided = true;
  }
  touch(v: Vessel): void {
    this.rails.delete(v.id);
  }
  angle(b: Body): number {
    return rotAngle(b, this.u.ut);
  }
  remove(v: Vessel): void {
    this.u.vessels = this.u.vessels.filter((x) => x !== v);
    this.rails.delete(v.id);
    for (const x of this.u.vessels)
      if (x.target?.id === v.id) {
        x.target = null;
        if (x.att && /target|dock/.test(x.att.mode)) x.att = null;
      }
  }
  find(id: string): Vessel | undefined {
    return this.u.vessels.find((v) => v.id === id) ?? this.u.vessels.find((v) => v.name.toLowerCase() === id.toLowerCase());
  }
  where(v: Vessel): { lat: number; lon: number; biome: string } {
    const b = bodyOf(this.u, v);
    return { ...latLon(b, v.r, this.u.ut), biome: biome(b, v.r, this.u.ut) };
  }
  hash(): string {
    const { sys, ...rest } = this.u;
    return createHash('sha256')
      .update(worldDigest(sys) + JSON.stringify(rest))
      .digest('hex')
      .slice(0, 16);
  }

  /** Sets inertial state from the resting place. */
  pin(v: Vessel, t = this.u.ut): void {
    const b = bodyOf(this.u, v),
      g = v.ground!;
    v.r = toInertial(b, scale(g.dir, g.rad), t);
    v.v = cross(spin(b), v.r);
    v.q = qnorm(qmul(qaxis([0, 0, 1], rotAngle(b, t)), g.q));
  }
  level(v: Vessel): void {
    const g = v.ground!,
      n = qrot(g.q, [0, 0, 1]);
    if (!g.tipped) g.q = qnorm(qmul(qbetween(n, surfaceNormal(bodyOf(this.u, v), g.dir)), g.q));
    this.pin(v);
  }

  /**
   * Flies a copy of one vessel to the ground without further commands: it holds surface retrograde with parachutes armed.
   * With `dropStages` it first separates everything below the command part, as before an entry.
   */
  rehearse(
    v: Vessel,
    dropStages: boolean,
    limit: number,
    from = this.u.ut,
    program = false,
  ): {
    ended: string;
    crew?: string;
    ut: number;
    lat?: number;
    lon?: number;
    biome?: string;
    touchdown?: string;
    maxG: number;
    maxQ: number;
    hottest: number;
    ablator: number;
  } {
    const u = structuredClone(this.u);
    u.vessels = [structuredClone(v)];
    u.events = [];
    u.ut = from;
    blind(u);
    const s = new Sim(u),
      c = u.vessels[0],
      who = crewOf(c),
      top = bodyOf(u, c).atm?.height ?? 0;
    // Planned burns belong to the commands left out, unless a program is to carry them out.
    if (!program || from !== this.u.ut) c.nodes = [];
    c.ap = null;
    c.stats.maxG = 0;
    c.stats.maxQ = 0;
    if (!program) {
      c.prog = null;
      c.throttle = 0;
      c.push = null;
      c.target = null;
      c.att = { mode: 'surface_retrograde' };
      c.settled = false;
    }
    if (dropStages && !program)
      for (let n = -1; n !== c.parts.length;) {
        n = c.parts.length;
        const p = c.parts.find((x) => x.parent && def(x).decouple && def(x).decouple !== 'self');
        if (p) separate(s, c, p);
      }
    if (!program) for (const p of c.parts) if (def(p).chute) p.used = true;
    let hottest = 0,
      passes = 0;
    const end = u.ut + limit,
      live = (): boolean => u.vessels.includes(c) && c.kind === 'craft';
    s.watch = () => {
      if (live()) for (const p of c.parts) hottest = Math.max(hottest, p.temp / def(p).maxTemp);
    };
    const stays = (): boolean =>
      !(program && c.prog && !c.prog.done && u.ut < from + 2e5) &&
      altitude(u, c) > top &&
      ['none', 'scan'].includes(nextEvent(u.sys, s.conic(c), true).type);
    while (live() && !c.ground && u.ut < end && passes < 4 && !stays()) {
      const r = s.advance(end - u.ut);
      if (r.events.some((e) => e.type === 'atmosphere')) passes++;
    }
    const w = c.ground ? s.where(c) : null,
      // The first loss is the cause; what follows are collisions with debris.
      last = live()
        ? [...u.events].reverse().find((e) => /landed|splashdown/.test(e.type))
        : u.events.find((e) => /vessel_lost|part_destroyed|structural_failure/.test(e.type));
    return {
      ended: c.ground
        ? c.ground.splash
          ? 'splashed down'
          : c.ground.tipped
            ? 'landed, tipped over'
            : 'landed'
        : !live()
          ? 'destroyed'
          : passes >= 4
            ? 'still in orbit after repeated passes through the upper atmosphere; lower the periapsis'
            : u.ut >= end
              ? 'still flying at the time limit'
              : 'stays in space on this path',
      ut: u.ut,
      ...(w ?? {}),
      touchdown: last?.msg,
      ...(who.length
        ? {
            crew: who.some((n) => u.crew[n].status === 'lost')
              ? 'LOST'
              : u.events.some((e) => e.type === 'crew_blackout')
                ? 'survive after a blackout'
                : 'survive',
          }
        : {}),
      maxG: c.stats.maxG,
      maxQ: c.stats.maxQ,
      hottest,
      ablator: total(c, 'ablator'),
    };
  }

  launch(craft: Craft, name: string, crew: string[], cost: number, grade: Grade = 'standard'): Vessel {
    const u = this.u,
      b = u.sys.bodies[u.sys.home],
      v = newVessel(u, craft, name, 'craft', b.id),
      mp = massProps(craft);
    const dir = latLonDir(LAUNCH_SITE.lat, LAUNCH_SITE.lon),
      east: V3 = [0, 1, 0];
    // Vessel +X faces east on the pad.
    const q = qnorm(qmul(qaxis([1, 0, 0], Math.PI / 2), [0, 0, 0, 1])),
      nose = qrot(q, [0, 0, 1]);
    let g = qnorm(qmul(qbetween(nose, dir), q));
    const x = qrot(g, [1, 0, 0]);
    g = qnorm(qmul(qaxis(dir, Math.atan2(dot(cross(x, east), dir), dot(x, east))), g));
    v.ground = { dir, rad: b.radius + surfaceHeight(b, dir) + mp.com[2] - topo(craft).bottomZ, q: g, splash: false, tipped: false };
    v.launchMass = mp.m;
    v.cost = cost;
    u.spent += cost;
    u.peak = Math.max(u.peak, u.spent - u.recovered);
    let i = 0;
    for (const p of v.parts)
      for (let s = 0; s < (def(p).crew ?? 0) && i < crew.length; s++) {
        p.crew.push(crew[i]);
        u.crew[crew[i]] = { ...u.crew[crew[i]], status: 'aboard', vessel: v.id };
        i++;
      }
    assignFates(u, v, grade);
    reach(u, v, b.id);
    this.pin(v);
    u.vessels.push(v);
    comms(this);
    v.dead = false;
    this.event(v, 'rollout', `${name} (${v.id}) is on the pad.`);
    this.frame(true);
    return v;
  }

  private conic(v: Vessel): Conic {
    return { body: v.body, t: this.u.ut, r: v.r, v: v.v };
  }
  private rail(v: Vessel): { c: Conic; ev: RailEvent } {
    let r = this.rails.get(v.id);
    if (!r) {
      const c = this.conic(v);
      r = { c, ev: nextEvent(this.u.sys, c) };
      this.rails.set(v.id, r);
    }
    return r;
  }
  /** Time until which the present unpowered orbit stays valid. */
  horizon(v: Vessel): number {
    const e = nextEvent(this.u.sys, this.conic(v), true);
    return e.type === 'scan' || e.type === 'none' ? Infinity : e.t;
  }
  private place(v: Vessel, t: number): void {
    if (v.ground) {
      this.pin(v, t);
      return;
    }
    const { c } = this.rail(v),
      s = kepler(this.u.sys.bodies[c.body].mu, c.r, c.v, t - c.t);
    v.r = s.r;
    v.v = s.v;
  }

  /** True when the vessel cannot be coasted analytically. */
  private needsTick(v: Vessel): boolean {
    const u = this.u,
      b = bodyOf(u, v),
      burning = topo(v).engines.some((e) => e.on) && burns(v, v.throttle, 0).length > 0;
    if (v.ground) return burning;
    if (burning || v.push) return true;
    const alt = len(v.r) - b.radius;
    if (b.atm ? alt < b.atm.height : alt < b.relief + 500 && agl(u, v) < Math.max(100, 1.5 * Math.abs(dot(v.v, norm(v.r))))) return true;
    if (v.kind !== 'craft' || v.dead) return false;
    if (v.att && !v.settled) {
      const d = targetDir(u, v);
      if (!d) return false;
      if (angleBetween(sight(v), d) < 0.009) {
        v.settled = true;
        return false;
      }
      const wheels = total(v, 'ec') > 0.01,
        jets = v.rcs && total(v, 'mono') > 0;
      return v.parts.some((p) => (def(p).torque && wheels) || (def(p).rcs && jets));
    }
    return false;
  }

  /** Contact while descending, or when a climbing vessel has run into rising ground. */
  private touching(v: Vessel): boolean {
    const h = agl(this.u, v);
    return h <= 0 && (dot(v.v, v.r) < 0 || h < -1.5);
  }

  /** Counts ignitions and refuses those beyond the rating. */
  private ignite(v: Vessel): void {
    for (const e of topo(v).engines) {
      const run = e.on && (v.throttle > 0 || def(e).engine!.fuel === 'solid') && !e.fault;
      if (!run) {
        if (e.lit) e.lit = false;
        continue;
      }
      if (e.lit) continue;
      if ((e.starts ?? 0) >= (def(e).engine!.ignitions ?? Infinity)) {
        strike(this, v, e, 'no ignitions left');
        continue;
      }
      e.lit = true;
      e.starts = (e.starts ?? 0) + 1;
    }
  }

  private step(v: Vessel, dt: number): void {
    const u = this.u,
      b = bodyOf(u, v);
    if (v.strict) this.ignite(v);
    if (v.ground) {
      const bs = burns(v, v.throttle, air(b, altitude(u, v)).p / 101325),
        F = bs.reduce((s, x) => s + x.thrust * x.e.dir, 0),
        m = massProps(v).m;
      if (F * dot(noseOf(v), norm(v.r)) > (m * b.mu) / dot(v.r, v.r) && !v.ground.tipped) {
        v.ground = null;
        v.drive = null;
        if (!v.att) v.settled = true;
        this.event(v, 'liftoff', `${v.name} lifted off from ${b.name}.`);
      } else {
        for (const x of bs) {
          consume(x, dt);
          u.propellant += x.mdot * dt;
        }
        this.pin(v, u.ut + dt);
        return;
      }
    }
    const res = tick(u, v, dt);
    // The flight computer resolves the measured acceleration along the indicated attitude.
    if (v.ap?.vec) {
      const q = attitudeOf(v);
      v.ap.vec = sub(v.ap.vec, q === v.q ? res.thrustDv : qrot(q, qrot(qconj(v.q), res.thrustDv)));
    }
    if ((u.realism.failures || u.realism.hidden) && res.burning) burnFate(this, v);
    if (u.realism.loads) {
      loads(this, v, res.q, res.alpha, res.accel, dt);
      if (!u.vessels.includes(v)) return;
    }
    if (res.ripped.length)
      this.event(
        v,
        'parachute_lost',
        `${v.name}: parachute torn off: ${res.ripped.join(', ')} (dynamic pressure ${(res.q / 1000).toFixed(1)} kPa).`,
        true,
      );
    for (const c of topo(v).chutes) {
      const ch = def(c).chute!;
      if (
        c.used &&
        c.dep === 0 &&
        res.q > 20 &&
        res.q < ch.maxQ * 0.9 &&
        len(airspeed(u, v)) < ch.speed &&
        dot(v.v, v.r) < 0 &&
        !c.fault &&
        !has(c, 'dead_unit')
      ) {
        c.dep = 1;
        c.limit = 0;
        v.rev++;
        this.event(v, 'parachute', `${c.id} opened partially at ${(altitude(u, v) / 1000).toFixed(1)} km.`);
      }
      if (c.dep === 1 && res.q < ch.maxQ * 0.24 && agl(u, v) < ch.alt) {
        c.dep = 2;
        c.limit = 0;
        v.rev++;
        this.event(v, 'parachute', `${c.id} opened fully at ${agl(u, v).toFixed(0)} m.`);
      }
    }
    if (res.q > 3000) {
      const p = v.parts.filter((x) => def(x).solar && def(x).deploys && x.dep);
      if (p.length)
        destroy(
          this,
          v,
          p.map((x) => x.id),
          `deployed solar panels torn off at ${(res.q / 1000).toFixed(1)} kPa`,
        );
    }
    if (res.overheated.length && u.vessels.includes(v))
      destroy(this, v, res.overheated, `overheated at ${(altitude(u, v) / 1000).toFixed(1)} km, ${len(v.v).toFixed(0)} m/s`);
  }

  /** Handles boundary crossings after powered flight. */
  private boundary(v: Vessel): void {
    const u = this.u,
      b = bodyOf(u, v),
      r = len(v.r);
    if (r > b.soi) {
      this.cross(v, transition(u.sys, this.conic(v), { t: u.ut, type: 'exit', body: b.parent! }));
      return;
    }
    for (const id of u.sys.children[b.id])
      if (len(sub(v.r, bodyState(u.sys, id, u.ut).r)) < u.sys.bodies[id].soi) {
        this.cross(v, transition(u.sys, this.conic(v), { t: u.ut, type: 'enter', body: id }));
        return;
      }
  }
  private cross(v: Vessel, c: Conic): void {
    v.body = c.body;
    v.r = c.r;
    v.v = c.v;
    this.touch(v);
    visit(v, c.body);
    // An armed burn was aimed along the old orbit: aim it again on the new one.
    if (v.ap?.kind === 'node' && !v.ap.data.lit) {
      const auto = v.ap.autoStage;
      startNode(this, v, v.ap.data.node);
      v.ap.autoStage = auto;
    }
    if (v.kind === 'craft') {
      const o = orbitOf(this.u, v),
        b = bodyOf(this.u, v);
      this.event(
        v,
        'soi_change',
        `${v.name} entered the sphere of influence of ${b.name}; periapsis ${((o.pe - b.radius) / 1000).toFixed(0)} km.`,
        true,
      );
    }
  }

  /** Power, comms, surface work and visit records. */
  private slow(): void {
    const u = this.u,
      dt = u.ut - u.clock.slow;
    u.clock.slow = u.ut;
    u.clock.since = 0;
    for (const v of [...u.vessels]) {
      if (v.kind !== 'craft') continue;
      if (dt > 0) {
        faultTick(this, v, dt);
        power(this, v, dt);
        surfaceWork(this, v, dt);
        crewTick(this, v, dt);
        if (v.strict) for (const p of v.parts) if (p.res.lh2) p.res.lh2 *= Math.exp((-0.004 * dt) / DAY);
      }
      if (v.ground) {
        cool(v, 280, dt);
        if (v.visited.includes(v.body + ':landed')) reach(u, v, v.body + ':landed');
        continue;
      }
      const b = bodyOf(u, v),
        alt = altitude(u, v),
        top = b.atm?.height ?? 0;
      if (alt > top) {
        cool(v, 250, dt);
        const add1 = (k: string): boolean => visit(v, k);
        add1(b.id + ':space');
        reach(u, v, b.id);
        reach(u, v, b.id + ':space');
        const o = orbitInfo(b.mu, v.r, v.v);
        const stable = o.pe - b.radius > (top || b.relief) && o.ap < b.soi;
        if (stable) reach(u, v, b.id + ':orbit');
        if (stable && add1(b.id + ':orbit'))
          this.event(
            v,
            'orbit',
            `${v.name} is in a stable orbit of ${b.name}: ${((o.pe - b.radius) / 1000).toFixed(1)} x ${((o.ap - b.radius) / 1000).toFixed(1)} km, inclination ${((o.inc * 180) / Math.PI).toFixed(1)} deg.`,
          );
      }
      this.trackNodes(v);
    }
    spaceWeather(this);
    comms(this);
  }
  private trackNodes(v: Vessel): void {
    while (v.nodes.length && v.nodes[0].ut < this.u.ut - 60 && v.ap?.kind !== 'node') {
      const n = v.nodes.shift()!;
      this.event(v, 'node_missed', `${v.name}: node ${n.id} passed without being executed and was removed.`, true);
    }
  }
  /** Set by the session to run commands that arrive after a signal delay. */
  deliver: ((q: Uplink) => { ok: boolean; text: string }) | null = null;
  private receive(): void {
    const u = this.u,
      due = u.uplink.filter((q) => q.at <= u.ut + 1e-6);
    if (!due.length) return;
    u.uplink = u.uplink.filter((q) => !due.includes(q));
    for (const q of due) {
      const v = u.vessels.find((x) => x.id === q.vessel),
        r = this.deliver?.(q) ?? { ok: false, text: 'no receiver' };
      this.event(
        v ?? null,
        r.ok ? 'command_received' : 'command_failed',
        `${v?.name ?? q.vessel}: ${q.tool} ${r.ok ? 'executed' : 'FAILED: ' + r.text}`,
        !r.ok,
      );
    }
  }
  /** The last step ended where a hidden failure begins; recording that instant would give it away. */ private secret = false;
  private record(): void {
    if (this.secret) return;
    for (const v of this.u.vessels) {
      if (v.kind !== 'craft') continue;
      let l = this.history.get(v.id);
      if (!l) this.history.set(v.id, (l = []));
      if (l.length && this.u.ut - l.at(-1)!.ut < RECORD) continue;
      l.push({ ut: this.u.ut, ...readAll(this.u, v) });
      if (l.length > RECORDS) l.shift();
    }
  }
  private frame(force = false): void {
    if (!force && this.u.ut - this.lastFrame < 0.5) return;
    this.lastFrame = this.u.ut;
    this.frames.push({
      ut: this.u.ut,
      v: this.u.vessels.map((v) => ({ id: v.id, b: v.body, p: v.r, q: attitudeOf(v), th: v.throttle, g: v.ground ? 1 : 0 })),
    });
    if (this.frames.length > 12000) {
      this.frames.splice(0, 4000);
      this.frameBase += 4000;
    }
  }

  /** Conditions that should end a coast precisely, excluding those already true. */
  private watchers(): (() => boolean)[] {
    const out: (() => boolean)[] = [],
      u = this.u;
    for (const v of u.vessels) {
      const p = v.prog;
      if (!p || p.done || v.dead) continue;
      const ph = p.src.phases[p.phase];
      if (ph?.until) out.push(() => !!evalOn(u, v, ph.until!));
      (p.src.triggers ?? []).forEach((t, i) => {
        if (t.repeat || p.fired[i] < 0) out.push(() => !!evalOn(u, v, t.when));
      });
    }
    return out.filter((f) => !f());
  }

  /**
   * Moves time forward. Steps depend only on the state, never on where the caller stops: powered steps are
   * always completed, and a coast step cut short is only looked into and flown in full by the next call.
   */
  advance(
    seconds: number,
    opts: { until?: string; vessel?: Vessel; stop?: 'all' | 'failures' | 'none'; samples?: number } = {},
  ): AdvanceResult {
    const u = this.u,
      from = u.ut,
      // Rounding makes the end independent of how a span was divided.
      end = Math.round((from + seconds) * 1e6) / 1e6,
      stop = opts.stop ?? 'all',
      id = opts.vessel?.id;
    let focus = opts.vessel;
    const slow = !!opts.until && compile(opts.until).names.some((n) => SLOW.has(n)),
      cond = opts.until && focus ? (v = focus): boolean => !!v && u.vessels.includes(v) && !!evalOn(u, v, opts.until!) : null;
    this.halt = false;
    if (cond?.()) return { reason: 'condition was already true', from, to: from, events: this.backlog.splice(0), samples: [] };
    this.resume();
    focus = id === undefined ? undefined : u.vessels.find((v) => v.id === id);
    const mark = u.events.length,
      early = this.backlog.splice(0);
    let reason = 'time elapsed',
      seen = mark;
    const samples: Record<string, number>[] = [],
      want = opts.samples ?? 0;
    // Rows start dense and are thinned as the flight goes on, so an early stop still gives a full table.
    let every = want ? Math.min(0.5, seconds / want) : Infinity,
      nextSample = from + every;
    const row = (): void => {
      const x: Record<string, number> = { ut: u.ut };
      if (focus && u.vessels.includes(focus)) this.onSample?.(x, focus);
      samples.push(x);
      if (samples.length >= 2 * want) {
        for (let i = samples.length - 2; i >= 0; i -= 2) samples.splice(i, 1);
        every *= 2;
      }
      nextSample = u.ut + every;
    };
    const interrupted = (): boolean => {
      if (!this.halt) return false;
      const fresh = u.events.slice(seen).filter((e) => e.critical),
        bad = u.vessels.some((v) => v.kind === 'craft' && !v.ground && v.parts.some((p) => p.crew.length))
          ? /lost|destroyed|failed|power_out|missed|anomaly|supplies|flare|radiation|blackout|asteroid/
          : /lost|destroyed|failed|power_out|missed|anomaly|blackout|asteroid/;
      seen = u.events.length;
      this.halt = false;
      const hit = fresh.find((e) => stop === 'all' || (stop === 'failures' && bad.test(e.type)));
      if (hit) reason = `event: ${hit.type}`;
      return !!hit;
    };
    while (u.ut < end - 1e-9) {
      if (!this.guided) {
        this.receive();
        for (const v of [...u.vessels]) if (v.ap || v.prog) guide(this, v);
        this.guided = true;
        // Guidance may finish or fail here; stop before the next step, which can be hours long.
        if (interrupted()) break;
      }
      const busy = u.vessels.filter((v) => this.needsTick(v));
      if (busy.length) this.tickAll(busy);
      else {
        const h = this.coastStep(),
          t0 = u.ut,
          full = t0 + h,
          met = cond && focus ? this.crossing(cond, focus, slow, t0, full, from, end) : null,
          to = Math.min(met ?? Infinity, end);
        focus = id === undefined ? undefined : u.vessels.find((v) => v.id === id);
        if (focus && nextSample < Math.min(full, to)) {
          const back = this.pose();
          while (nextSample < Math.min(full, to)) {
            if (nextSample > from) {
              this.look(nextSample, back);
              row();
            } else nextSample += every;
          }
          this.unlook(t0, back);
        }
        if (to < full - EDGE) {
          this.observe(to);
          if (met !== null && met <= end) reason = 'condition met';
          break;
        }
        u.ut = full;
        for (const v of [...u.vessels]) this.settleRail(v);
        this.aim();
        this.pairs();
        this.slow();
      }
      this.guided = false;
      this.frame();
      this.record();
      this.watch?.(this);
      if (focus && u.ut >= nextSample - 1e-6 && u.ut > from) row();
      if (u.ut > from && cond?.()) {
        reason = 'condition met';
        break;
      }
      if (interrupted()) break;
    }
    this.frame(true);
    return { reason, from, to: u.ut, events: [...early, ...u.events.slice(mark)], samples };
  }

  /** One short step for vessels under power, in air or near the ground. */
  private tickAll(busy: Vessel[]): void {
    this.secret = false;
    const u = this.u;
    let h = 0.05;
    for (const v of busy) {
      const b = bodyOf(u, v),
        alt = altitude(u, v);
      if (alt < (b.atm?.height ?? b.relief + 2000)) h = Math.min(h, 0.02);
    }
    // Fix every coasting trajectory to the current instant before time moves.
    for (const v of u.vessels) if (!v.ground && !busy.includes(v)) this.rail(v);
    for (const v of busy) {
      this.touch(v);
      if (u.vessels.includes(v)) this.step(v, h);
    }
    u.ut += h;
    u.clock.since += h;
    for (const v of [...u.vessels]) {
      if (busy.includes(v)) {
        const b = bodyOf(u, v);
        if (!v.ground && len(v.r) > b.soi) this.boundary(v);
        const alt = len(v.r) - b.radius;
        if (!v.ground && alt < b.relief + 3000 && (b.surface ? this.touching(v) : alt < 0)) {
          if (b.surface) contact(this, v);
          else
            destroy(
              this,
              v,
              v.parts.map((p) => p.id),
              `crushed inside ${b.name}`,
            );
        }
      } else this.settleRail(v);
    }
    this.aim(busy);
    this.pairs();
    if (u.clock.since >= 1) {
      for (const v of busy) if (u.vessels.includes(v) && !v.ground) this.boundary(v);
      this.slow();
    }
  }

  /** Length of the next coast step, from the state alone. */
  private coastStep(): number {
    const u = this.u;
    let h = 7200,
      fate = Infinity;
    for (const q of u.uplink) h = Math.min(h, q.at - u.ut);
    if (u.realism.storms) h = Math.min(h, flareEdge(u) - u.ut);
    if (u.campaign && u.campaign.nextOffer > u.ut) h = Math.min(h, u.campaign.nextOffer - u.ut);
    if (u.mission.deadline > u.ut) h = Math.min(h, u.mission.deadline - u.ut + 0.01);
    for (const v of u.vessels) {
      h = Math.min(h, coastLimit(u, v));
      if (!v.ground) {
        h = Math.min(h, this.rail(v).ev.t - u.ut);
        // Visit every apsis, and sample one-way or slow arcs.
        if (v.kind === 'craft') {
          const o = orbitOf(u, v);
          for (const t of [o.tPe, o.tAp]) if (t > 1) h = Math.min(h, t);
          if (!(o.period < 43000)) h = Math.min(h, Math.max(1, (0.05 * len(v.r)) / len(v.v)));
        }
      }
      if ((u.realism.failures || u.realism.hidden) && v.kind === 'craft') fate = Math.min(fate, fateTime(v, u.ut) - u.ut);
      if (u.realism.lifeSupport && v.parts.some((p) => p.crew.length)) h = Math.min(h, 3600);
      if (v.drive) h = Math.min(h, 10);
      if (v.parts.some((p) => p.on && ((def(p).drill && v.ground) || (def(p).refine && total(v, 'ore') > 0)))) h = Math.min(h, 10);
      if (v.nodes.length && v.nodes[0].ut + 60.5 > u.ut) h = Math.min(h, v.nodes[0].ut + 60.5 - u.ut);
    }
    h = Math.max(this.gapLimit(Math.min(h, fate)), 1e-3);
    const w = this.watchers();
    if (w.length && h > 0.2) {
      const t0 = u.ut,
        back = this.pose(),
        hit = (t: number): boolean => {
          this.look(t, back);
          return w.some((f) => f());
        };
      if (hit(t0 + h)) h = narrow(hit, t0, t0 + h) - t0;
      this.unlook(t0, back);
    }
    this.secret = h >= fate - 1e-6;
    return h;
  }

  /** First time in a coast step at which the caller's condition holds; the search grid follows from the step alone. */
  private crossing(
    cond: (v: Vessel) => boolean,
    focus: Vessel,
    slow: boolean,
    t0: number,
    full: number,
    from: number,
    end: number,
  ): number | null {
    let back = this.pose(),
      found: number | null = null;
    const hit = (t: number): boolean => {
      if (!slow) {
        this.look(t, back);
        return cond(focus);
      }
      this.unlook(t0, back);
      this.observe(t);
      const v = this.u.vessels.find((x) => x.id === focus.id),
        yes = !!v && cond(v);
      this.resume();
      back = this.pose();
      focus = this.u.vessels.find((x) => x.id === focus.id)!;
      return yes;
    };
    for (let t = t0; t < full && t < end && found === null;) {
      this.look(t, back);
      const next = Math.min(full, t + (focus.ground ? 60 : Math.max(0.05, cadence(this.u, focus))));
      if (next > from && hit(next)) {
        // On the same microsecond grid as the ends of calls, so that no call can end between the change and its report.
        const x = Math.ceil(narrow(hit, t, next, 5e-7) * 1e6) / 1e6;
        if (x > from) found = x;
      }
      t = next;
    }
    this.unlook(t0, back);
    // At the very end of the step the ordinary check applies, after slower quantities are updated.
    return found !== null && found < full - EDGE ? found : null;
  }

  private pose(): Map<Vessel, Pick<Vessel, 'r' | 'v' | 'q' | 'w'>> {
    return new Map(this.u.vessels.map((v) => [v, { r: v.r, v: v.v, q: v.q, w: v.w }]));
  }
  /** Puts vessels back exactly as they were. */
  private unlook(t: number, back: ReturnType<Sim['pose']>): void {
    for (const [v, p] of back) Object.assign(v, p);
    this.u.ut = t;
  }
  /** Moves coasting vessels to time t for a look. */
  private look(t: number, back: ReturnType<Sim['pose']>): void {
    const u = this.u;
    this.unlook(t, back);
    for (const v of u.vessels) this.place(v, t);
    this.aim();
  }
  /** Turns coasting vessels that hold an attitude. Runs once all are in place, since a target moves as well. */
  private aim(busy: Vessel[] = []): void {
    for (const v of this.u.vessels)
      if (!v.ground && v.att && v.settled && !v.dead && !busy.includes(v)) {
        const d = targetDir(this.u, v);
        if (d) v.q = qnorm(qmul(qbetween(sight(v), d), v.q));
      }
  }
  /** Shows the state at time t inside an unfinished step. Nothing it raises is reported unless a command makes it real. */
  private observe(t: number): void {
    const u = this.u,
      n = u.events.length;
    this.anchor = { u: this.copy(), rails: new Map(this.rails), pending: [] };
    u.ut = t;
    for (const v of [...u.vessels]) this.settleRail(v);
    this.aim();
    this.slow();
    this.anchor.pending = u.events.splice(n);
    this.halt = false;
  }
  onSample: ((row: Record<string, number>, v: Vessel) => void) | null = null;

  /** An asteroid, with anything attached to it, reaches a body. */
  meteor(v: Vessel): void {
    const b = bodyOf(this.u, v);
    this.u.flags['rock_hit:' + b.id] = this.u.ut;
    for (const c of crewOf(v)) {
      this.u.crew[c] = { ...this.u.crew[c], status: 'lost' };
      this.event(v, 'crew_lost', `${c} was lost.`, true);
    }
    this.event(v, 'asteroid_impact', `${v.kind === 'rock' ? v.name : `The asteroid held by ${v.name}`} struck ${b.name}.`, true);
    this.remove(v);
  }
  /** Moves a coasting vessel to the current time and handles its due event. */
  private settleRail(v: Vessel): void {
    const u = this.u;
    if (!u.vessels.includes(v)) return;
    if (v.strict) for (const e of topo(v).engines) if (e.lit) e.lit = false;
    if (v.ground) {
      this.pin(v);
      return;
    }
    this.place(v, u.ut);
    const { ev } = this.rail(v);
    v.g = 0;
    if (!v.dead) v.w = [0, 0, 0];
    if (ev.t > u.ut + 1e-6) return;
    if (ev.type === 'exit' || ev.type === 'enter') {
      this.cross(v, transition(u.sys, this.conic(v), { ...ev, t: u.ut }));
      return;
    }
    if (ev.type === 'air') {
      this.touch(v);
      if (v.kind === 'debris') {
        this.remove(v);
        return;
      }
      if (v.kind === 'rock') {
        this.meteor(v);
        return;
      }
      // Rounding can leave the vessel a hair above the boundary, which would raise the event again.
      const top = bodyOf(u, v).radius + bodyOf(u, v).atm!.height;
      if (len(v.r) >= top) v.r = scale(v.r, (top - 0.01) / len(v.r));
      this.event(v, 'atmosphere', `${v.name} is entering the atmosphere of ${bodyOf(u, v).name} at ${len(v.v).toFixed(0)} m/s.`, true);
      return;
    }
    if (ev.type === 'low' && v.kind !== 'craft') {
      this.remove(v);
      return;
    }
    if (ev.type === 'low' && !bodyOf(u, v).surface) {
      destroy(
        this,
        v,
        v.parts.map((p) => p.id),
        `flew into ${bodyOf(u, v).name}`,
      );
      return;
    }
    this.touch(v);
  }

  /** Shortens coasts so passing vessels are not stepped over. */
  private gapLimit(h: number): number {
    const l = this.u.vessels;
    for (let i = 0; i < l.length; i++)
      for (let j = i + 1; j < l.length; j++) {
        const a = l[i],
          b = l[j];
        if (a.body !== b.body || (a.ground && b.ground) || a.kind === 'debris' || b.kind === 'debris') continue;
        const d = sub(b.r, a.r),
          g = len(d);
        if (g < 50000) {
          const s = len(sub(b.v, a.v));
          if (s > 0.01) h = Math.min(h, Math.max(s > 100 ? 0.002 : 0.05, (0.2 * Math.max(0.5, g - 5)) / s));
        }
      }
    return h;
  }
  private pairs(): void {
    const l = this.u.vessels;
    for (let i = 0; i < l.length; i++)
      for (let j = i + 1; j < l.length; j++) {
        const a = l[i],
          b = l[j];
        if (a.body !== b.body || a.ground || b.ground || a.kind === 'debris' || b.kind === 'debris') continue;
        if (Math.abs(a.r[0] - b.r[0]) > 150 || Math.abs(a.r[1] - b.r[1]) > 150 || Math.abs(a.r[2] - b.r[2]) > 150) continue;
        proximity(this, a, b);
        if (this.u.vessels !== l) return;
      }
  }
}
export { add, qconj };
